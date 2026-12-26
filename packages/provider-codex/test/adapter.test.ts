import type { AgentEvent, ProviderErrorKind } from '@reviewloop/contracts';
import { type AgentRunRequest, ProviderError } from '@reviewloop/core/ports';
import { describe, expect, it } from 'vitest';
import { until } from '../../../tests/support/clock.js';
import {
  codexAnswer,
  codexFailure,
  type CodexPlan,
  type CodexRun,
  DONE,
  makeCodexProgram,
  say,
  THREAD,
} from '../../../tests/support/providers/codex.js';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { createCodexAdapter } from '../src/index.js';

const SECRET = ['sk', 'proj', 'a1B2'.repeat(10)].join('-');
const never = new AbortController().signal;

function setup(runs: readonly CodexRun[], plan: CodexPlan = {}) {
  const { program, calls } = makeCodexProgram({ runs, ...plan });
  const adapter = createCodexAdapter({
    env: { PATH: process.env['PATH'], HOME: '/home/ada', OPENAI_API_KEY: 'key', LEAK: 'x' },
    redact: (text) => text.replaceAll(SECRET, '[redacted]'),
    now: () => 0,
    program,
    killAfterMs: 200,
  });
  const events: AgentEvent[] = [];
  const spawned: unknown[] = [];
  const workspace = makeTmpDir();
  const request: AgentRunRequest = {
    attemptId: 'a',
    role: 'initialReview',
    model: 'gpt-test',
    effort: 'high',
    access: 'read-only',
    workspace,
    prompt: { system: 'SYSTEM', task: 'TASK' },
    outputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    billingMode: 'subscription',
    allowPaidOverage: false,
    onSpawn: (process) => spawned.push(process),
  };
  return {
    adapter,
    calls,
    events,
    spawned,
    workspace,
    run: (change: Partial<AgentRunRequest> = {}, signal = never) =>
      adapter.run({ ...request, ...change }, (event) => events.push(event), signal),
  };
}
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('a run', () => {
  it('passes on exactly the settings, and returns the answer', async () => {
    const t = setup([codexAnswer({ ok: true })]);
    expect(await t.run()).toEqual({ output: { ok: true } });
    const [call] = t.calls();
    expect(call?.stdin).toBe('# Instructions\n\nSYSTEM\n\n# Task\n\nTASK');
    expect(call?.schema).toMatchObject({ type: 'object' });
    const args = call?.args ?? [];
    expect(args.slice(0, 3)).toEqual(['exec', '--ignore-user-config', '--ignore-rules']);
    const after = (name: string) => args[args.indexOf(name) + 1];
    expect(after('--model')).toBe('gpt-test');
    expect(after('--effort')).toBe('high');
    expect(after('--cd')).toBe(t.workspace);
    const config = args.filter((_, i) => args[i - 1] === '--config');
    expect(config).toEqual(
      expect.arrayContaining([
        'default_permissions="reviewloop"',
        'permissions.reviewloop.network={enabled=false}',
        'forced_login_method="chatgpt"',
        'approval_policy="never"',
        'web_search="disabled"',
      ]),
    );
    expect(args).not.toContain('--sandbox');
    expect(args.join()).not.toMatch(/sandbox_mode|danger/);
    expect(call?.env).not.toHaveProperty('OPENAI_API_KEY');
    expect(call?.env).not.toHaveProperty('LEAK');
    expect(call?.env).not.toHaveProperty('REVIEWLOOP_LAUNCH');
  });

  it('reports session, messages, commands and usage', async () => {
    const command = {
      type: 'command_execution',
      id: 'c',
      command: `cat ${'x'.repeat(500)}`,
      aggregated_output: 'the content of a file',
      status: 'completed',
    };
    const t = setup([
      {
        lines: [
          THREAD,
          { type: 'item.completed', item: command },
          { type: 'item.completed', item: { id: 'r', type: 'reasoning', text: 'hm' } },
          { type: 'error', message: 'Reconnecting... 1/5' },
          { type: 'something.new' },
          say('"first"'),
          say('"last"'),
          DONE,
        ],
      },
    ]);
    expect(await t.run()).toEqual({ output: 'last' });
    expect(t.spawned).toHaveLength(1);
    expect(t.events.map((e) => e.kind)).toEqual([
      'session',
      'tool',
      'warning',
      'message',
      'message',
      'usage',
    ]);
    expect(t.events[1]).toMatchObject({ name: 'command' });
    expect(JSON.stringify(t.events)).not.toContain('content of a file');
    expect(JSON.stringify(t.events[1]).length).toBeLessThan(400);
    expect(t.events.at(-1)).toMatchObject({
      usage: { model: 'gpt-test', inputTokens: 10, cachedInputTokens: 4, outputTokens: 3 },
    });
  });

  it('continues the same session for a correction', async () => {
    const t = setup([codexAnswer({})]);
    await t.run({ repair: { sessionId: 'thread-1', errors: ['summary: missing'] } });
    const [call] = t.calls();
    expect(call?.args.slice(-3)).toEqual(['resume', '--', 'thread-1']);
    expect(call?.stdin).toContain('- summary: missing');
    expect(call?.stdin).not.toContain('TASK');
    expect(call?.schema).not.toBeNull();
    expect(call?.args).toContain('default_permissions="reviewloop"');
  });

  it('leaves it to the engine to reject an answer that is no JSON, or missing', async () => {
    expect(await setup([{ lines: [THREAD, say('Hello!'), DONE] }]).run()).toEqual({
      output: 'Hello!',
    });
    expect(await setup([{ lines: [THREAD, DONE] }]).run()).toEqual({ output: null });
  });

  it('is only possible for reading', async () => {
    const t = setup([codexAnswer({})]);
    await expect(t.run({ access: 'workspace-write' })).rejects.toMatchObject({
      kind: 'CAPABILITY_MISSING',
    });
    expect(t.calls()).toEqual([]);
  });
});

describe('a failure', () => {
  const cases: [string, ProviderErrorKind][] = [
    ["You've hit your usage limit. Try again in 3 days.", 'RATE_LIMITED'],
    ['{"error":{"type":"usage_limit_reached"}}', 'RATE_LIMITED'],
    ['exceeded retry limit, last status: 429 Too Many Requests', 'RATE_LIMITED'],
    ['{"code":"model_not_found"}', 'MODEL_UNAVAILABLE'],
    ['usage_not_included', 'MODEL_UNAVAILABLE'],
    ['unexpected status 401 Unauthorized', 'NOT_AUTHENTICATED'],
    ['token_expired', 'NOT_AUTHENTICATED'],
    ['Selected model is at capacity. Please try a different model.', 'TRANSIENT'],
    ['stream disconnected before completion: x', 'TRANSIENT'],
    ['unexpected status 503 Service Unavailable', 'TRANSIENT'],
    ['something else', 'PROVIDER_ERROR'],
  ];
  it.each(cases)('%j is %s', async (message, kind) => {
    const t = setup([codexFailure(message)]);
    const error: unknown = await t.run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind, message: `Codex: ${message}`, resetsAt: null });
    expect(t.calls()).toHaveLength(1);
  });

  it.each<[string, CodexRun, RegExp]>([
    ['a crash', { lines: [THREAD], stderr: 'panic!', exit: 101 }, /panic!/],
    ['a line that is no JSON', { lines: [THREAD, '{oops'] }, /oops/],
    ['an end without an answer', { lines: [THREAD, say('{}')] }, /without finishing/],
    ['a failure that ends with code 0', { ...codexFailure('odd'), exit: 0 }, /odd/],
  ])('%s is an error, never a result', async (_, run, message) => {
    await expect(setup([run]).run()).rejects.toMatchObject({
      kind: 'PROVIDER_ERROR',
      message: expect.stringMatching(message) as string,
    });
  });

  it('shows no secret, and not endless output', async () => {
    const stderr = `${'noise '.repeat(50_000)} key ${SECRET} end`;
    const error = (await setup([{ lines: [], stderr, exit: 1 }])
      .run()
      .catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/key \[redacted\] end$/);
    expect(error.message.length).toBeLessThan(700);
  });

  it('of the program to exist is reported', async () => {
    const adapter = createCodexAdapter({ env: process.env, redact: String, now: () => 0 });
    await expect(adapter.checkHealth('subscription', never)).rejects.toMatchObject({
      kind: 'CAPABILITY_MISSING',
    });
  });
});

describe('stopping', () => {
  it('ends the program and its children, even if they ignore it', async () => {
    const t = setup([{ lines: [THREAD], hang: true }]);
    const controller = new AbortController();
    const running = t.run({}, controller.signal);
    await until(() => t.events.length > 0);
    const pids = t.calls()[0]?.pids ?? [];
    expect(pids.map(isAlive)).toEqual([true, true]);
    controller.abort();
    await expect(running).rejects.toMatchObject({ kind: 'CANCELLED' });
    await until(() => !pids.some(isAlive));
  });

  it('before the start starts nothing', async () => {
    const t = setup([codexAnswer({})]);
    await expect(t.run({}, AbortSignal.abort())).rejects.toMatchObject({ kind: 'CANCELLED' });
    expect(t.calls()).toEqual([]);
  });

  it('starts nothing when the engine refuses, and passes its reason on', async () => {
    const reason = new Error('paused');
    const t = setup([codexAnswer({})]);
    const onSpawn = () => {
      throw reason;
    };
    await expect(t.run({ onSpawn })).rejects.toBe(reason);
    expect(t.calls()).toEqual([]);
  });
});

it('another address is refused when the plan pays', async () => {
  const { program, calls } = makeCodexProgram({ runs: [codexAnswer({})] });
  const adapter = createCodexAdapter({
    env: process.env,
    redact: String,
    now: () => 0,
    program,
    baseUrl: 'http://127.0.0.1:1',
  });
  await expect(
    adapter.run(
      { billingMode: 'subscription', access: 'read-only' } as AgentRunRequest,
      () => undefined,
      never,
    ),
  ).rejects.toMatchObject({ kind: 'CAPABILITY_MISSING' });
  expect(calls()).toEqual([]);
});
