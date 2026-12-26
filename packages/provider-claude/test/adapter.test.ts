import type { AgentEvent, ProviderErrorKind } from '@reviewloop/contracts';
import { type AgentRunRequest, ProviderError } from '@reviewloop/core/ports';
import { createSandboxRunner, SandboxError, type SandboxRunner } from '@reviewloop/security';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { until } from '../../../tests/support/clock.js';
import {
  assistant,
  claudeAnswer,
  claudeFailure,
  claudeResult,
  type ClaudeRun,
  makeClaudeProgram,
  makeOpenSandbox,
  rateLimit,
} from '../../../tests/support/providers/claude.js';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { createClaudeAdapter } from '../src/index.js';

const never = new AbortController().signal;

function setup(
  runs: readonly ClaudeRun[],
  {
    sandbox = makeOpenSandbox(),
    baseUrl,
    initialize = {},
  }: { sandbox?: SandboxRunner; baseUrl?: string; initialize?: object } = {},
) {
  const { program, root, calls } = makeClaudeProgram({ runs, initialize });
  const home = realpathSync(makeTmpDir());
  const workspace = join(home, 'repo');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'a.txt'), 'old');
  writeFileSync(join(home, 'secret'), 'secret');
  const adapter = createClaudeAdapter({
    env: { PATH: process.env['PATH'], HOME: home, ANTHROPIC_API_KEY: 'key', LEAK: 'x' },
    sandbox,
    redact: (text) => text.replaceAll('hunter2', '[redacted]'),
    now: () => 0,
    program,
    killAfterMs: 200,
    ...(baseUrl !== undefined && { baseUrl }),
  });
  const events: AgentEvent[] = [];
  const spawned: unknown[] = [];
  const request: AgentRunRequest = {
    attemptId: 'a',
    role: 'planning',
    model: 'claude-test',
    effort: 'high',
    access: 'read-only',
    workspace,
    prompt: { system: 'SYSTEM', task: 'TASK' },
    outputSchema: { type: 'object' },
    billingMode: 'subscription',
    allowPaidOverage: false,
    onSpawn: (process) => spawned.push(process),
  };
  return {
    root,
    calls,
    events,
    spawned,
    home,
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
  it('passes on exactly the settings, and returns the report', async () => {
    const sandbox = makeOpenSandbox();
    const t = setup([claudeAnswer({ ok: true })], { sandbox });
    expect(await t.run()).toEqual({ output: { ok: true } });
    const [call] = t.calls();
    expect(call?.prompt).toBe('TASK');
    expect(call?.system).toEqual(['SYSTEM']);
    expect(call?.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(call?.env).not.toHaveProperty('LEAK');
    expect(call?.env['TMPDIR']).toMatch(/rl-claude-/);
    expect(existsSync(call?.env['TMPDIR'] ?? '')).toBe(false);
    expect(call?.env['CLAUDE_CODE_TMPDIR']).toBe(call?.env['TMPDIR']);
    expect(t.spawned).toHaveLength(1);
    expect(sandbox.commands).toHaveLength(1);
    expect(sandbox.commands[0]?.hosts).toEqual([
      'api.anthropic.com',
      'platform.claude.com',
      'claude.ai',
    ]);
    expect(sandbox.commands[0]?.write.allow).not.toContain(t.workspace);
  });

  it('reports session, model, messages, tools and usage', async () => {
    const use = {
      type: 'tool_use',
      id: 't',
      name: 'Write',
      input: { file_path: 'a.txt', content: 'the whole file' },
    };
    const message = assistant('Looking.');
    const t = setup([
      {
        messages: [
          { ...message, message: { ...message.message, content: [use] } },
          message,
          rateLimit({ status: 'allowed_warning', resetsAt: 100 }),
          claudeResult({ structured_output: 1 }),
        ],
      },
    ]);
    await t.run();
    expect(t.events).toMatchObject([
      { kind: 'session', sessionId: 'session-1' },
      { kind: 'servedModel', model: 'claude-test' },
      { kind: 'tool', name: 'Write', summary: 'a.txt' },
      { kind: 'servedModel' },
      { kind: 'message', text: 'Looking.' },
      { kind: 'rateLimit', limited: false, resetsAt: 100_000, usingPaidOverage: false },
      {
        kind: 'usage',
        usage: {
          model: 'claude-test',
          inputTokens: 10,
          cachedInputTokens: 4,
          outputTokens: 3,
          providerCostEstimateUsd: 0.01,
        },
      },
    ]);
    expect(JSON.stringify(t.events)).not.toContain('the whole file');
  });

  it('accepts a dated name of the same model, and extra usage of a small one', async () => {
    const modelUsage = {
      'claude-test-20260101': {
        inputTokens: 1,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        costUSD: 0,
      },
      'claude-small': { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, costUSD: 0 },
    };
    const t = setup([
      {
        messages: [
          assistant('x', { model: 'claude-test-20260101' }),
          claudeResult({ structured_output: 1, modelUsage }),
        ],
      },
    ]);
    expect(await t.run()).toEqual({ output: 1 });
    expect(t.events).toContainEqual({ kind: 'servedModel', model: 'claude-test' });
    expect(t.events.filter((e) => e.kind === 'usage')).toHaveLength(2);
  });

  it('continues the same session for a correction', async () => {
    const t = setup([claudeAnswer({})]);
    await t.run({ repair: { sessionId: 'session-1', errors: ['summary: missing'] } });
    const [call] = t.calls();
    expect(call?.args.join(' ')).toMatch(/--resume[= ]session-1/);
    expect(call?.prompt).toContain('- summary: missing');
  });

  it('leaves it to the engine to reject a missing report', async () => {
    expect(await setup([{ messages: [assistant('Hi'), claudeResult()] }]).run()).toEqual({
      output: null,
    });
  });
});

describe('the use of tools', () => {
  it('is checked by the real hook', async () => {
    const t = setup([
      claudeAnswer({}, [
        { name: 'Read', input: { file_path: 'a.txt' } },
        { name: 'Read', input: { file_path: '../secret' } },
        { name: 'Edit', input: { file_path: 'a.txt', old_string: 'old', new_string: 'new' } },
        { name: 'Write', input: { file_path: '../evil', content: 'x' } },
        { name: 'Bash', input: { command: 'id' } },
      ]),
    ]);
    await t.run({ access: 'workspace-write' });
    expect(t.calls()[0]?.tools).toEqual([true, false, true, false, false]);
    expect(readFileSync(join(t.workspace, 'a.txt'), 'utf8')).toBe('new');
    expect(existsSync(join(t.home, 'evil'))).toBe(false);
    expect(t.events.filter((e) => e.kind === 'warning')).toHaveLength(3);
  });

  it('needs a program that denies when the hook fails', async () => {
    const initialize = { hook_on_failure_supported: false };
    const t = setup([claudeAnswer({})], { initialize });
    await expect(t.run()).rejects.toMatchObject({ kind: 'PROVIDER_ERROR' });
    expect(t.calls()).toEqual([]);
  });

  it('is only reading for the planner', async () => {
    const edit = { file_path: 'a.txt', old_string: 'old', new_string: 'new' };
    const t = setup([claudeAnswer({}, [{ name: 'Edit', input: edit }])]);
    await t.run();
    expect(readFileSync(join(t.workspace, 'a.txt'), 'utf8')).toBe('old');
  });
});

describe('what the program says at the start', () => {
  const cases: [string, Record<string, unknown>, ProviderErrorKind][] = [
    [
      'another tool',
      { tools: ['Read', 'Glob', 'Grep', 'StructuredOutput', 'Bash'] },
      'POLICY_VIOLATION',
    ],
    ['a missing tool', { tools: ['Read', 'StructuredOutput'] }, 'CAPABILITY_MISSING'],
    ['a tool server', { mcp_servers: [{ name: 'x', status: 'connected' }] }, 'POLICY_VIOLATION'],
    ['a plugin', { plugins: [{ name: 'x', path: '/x' }] }, 'POLICY_VIOLATION'],
    ['another permission mode', { permissionMode: 'bypassPermissions' }, 'POLICY_VIOLATION'],
    ['a key instead of the login', { apiKeySource: 'apiKeyHelper' }, 'AUTH_MODE_MISMATCH'],
    ['another model', { model: 'claude-other' }, 'MODEL_SUBSTITUTED'],
  ];
  it.each(cases)('ends the run for %s, and no report counts', async (_, init, kind) => {
    const t = setup([{ ...claudeAnswer({}), init }]);
    await expect(t.run()).rejects.toMatchObject({ kind });
  });

  it('may name plugins that are part of the program', async () => {
    const plugins = [{ name: 'cc-plugin-verbs', path: 'builtin' }];
    expect(await setup([{ ...claudeAnswer({}), init: { plugins } }]).run()).toEqual({ output: {} });
  });

  it('must come first', async () => {
    const t = setup([{ ...claudeAnswer({}), noInit: true }]);
    await expect(t.run()).rejects.toMatchObject({ kind: 'POLICY_VIOLATION' });
  });

  it('must be a key when API billing is configured', async () => {
    const t = setup([claudeAnswer({})]);
    expect(await t.run({ billingMode: 'apiKey' })).toEqual({ output: {} });
    const none = setup([{ ...claudeAnswer({}), init: { apiKeySource: 'none' } }]);
    await expect(none.run({ billingMode: 'apiKey' })).rejects.toMatchObject({
      kind: 'AUTH_MODE_MISMATCH',
    });
  });
});

describe('a failure', () => {
  const codes: [string, ProviderErrorKind][] = [
    ['authentication_failed', 'NOT_AUTHENTICATED'],
    ['oauth_org_not_allowed', 'NOT_AUTHENTICATED'],
    ['billing_error', 'PAID_OVERAGE_DETECTED'],
    ['rate_limit', 'RATE_LIMITED'],
    ['overloaded', 'TRANSIENT'],
    ['server_error', 'TRANSIENT'],
    ['model_not_found', 'MODEL_UNAVAILABLE'],
    ['a_new_code', 'PROVIDER_ERROR'],
    ['toString', 'PROVIDER_ERROR'],
  ];
  it.each(codes)('%s is %s', async (code, kind) => {
    const t = setup([claudeFailure(code, 'It said no to hunter2.')]);
    const error: unknown = await t.run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind, message: `Claude: ${code}: It said no to [redacted].` });
    expect(t.calls()).toHaveLength(1);
  });

  it('by a limit says when it ends', async () => {
    const failure = claudeFailure('rate_limit', 'Limit reached');
    const limit = rateLimit({ status: 'rejected', resetsAt: 1_800_000_000 });
    const t = setup([{ ...failure, messages: [limit, ...failure.messages] }]);
    await expect(t.run()).rejects.toMatchObject({
      kind: 'RATE_LIMITED',
      resetsAt: 1_800_000_000_000,
    });
  });

  it.each<[string, ClaudeRun, ProviderErrorKind, RegExp]>([
    [
      'a refusal',
      {
        messages: [
          {
            type: 'system',
            subtype: 'model_refusal_no_fallback',
            original_model: '$MODEL',
            request_id: null,
            content: 'I cannot help with that',
          },
          claudeResult(),
        ],
      },
      'PROVIDER_REFUSED',
      /cannot help/,
    ],
    [
      'too many bad reports',
      {
        messages: [
          claudeResult({
            subtype: 'error_max_structured_output_retries',
            is_error: true,
            errors: [],
          }),
        ],
      },
      'INVALID_AGENT_OUTPUT',
      /report/,
    ],
    ['a crash', { messages: [], stderr: 'panic!', exit: 101 }, 'PROVIDER_ERROR', /panic!/],
    ['an end without a result', { messages: [assistant('Hm')] }, 'PROVIDER_ERROR', /Claude:/],
    ['a line that is no JSON', { messages: ['{oops'], exit: 1 }, 'PROVIDER_ERROR', /Claude:/],
  ])('by %s is an error, never a result', async (_, run, kind, message) => {
    await expect(setup([run]).run()).rejects.toMatchObject({
      kind,
      message: expect.stringMatching(message) as string,
    });
  });
});

describe('what must not go on', () => {
  const report = claudeResult({ structured_output: { ok: true } });
  const overage = rateLimit({ status: 'allowed', isUsingOverage: true });

  it('is stopped when another model answers', async () => {
    const t = setup([{ messages: [assistant('x', { model: 'claude-other' })], hang: true }]);
    await expect(t.run()).rejects.toMatchObject({ kind: 'MODEL_SUBSTITUTED' });
  });

  it('is stopped when another model takes over after a refusal', async () => {
    const switched = {
      type: 'system',
      subtype: 'model_refusal_fallback',
      trigger: 'refusal',
      direction: 'retry',
      original_model: '$MODEL',
      fallback_model: 'claude-other',
      request_id: null,
    };
    const t = setup([{ messages: [switched, report] }]);
    await expect(t.run()).rejects.toMatchObject({ kind: 'MODEL_SUBSTITUTED' });
  });

  it('is stopped when it starts to cost, unless the user allowed that', async () => {
    for (const info of [overage, rateLimit({ status: 'rejected', overageInUse: true })]) {
      const t = setup([{ messages: [info, report] }]);
      await expect(t.run()).rejects.toMatchObject({ kind: 'PAID_OVERAGE_DETECTED' });
      expect(t.events).toContainEqual(expect.objectContaining({ usingPaidOverage: true }));
      expect(await t.run({ allowPaidOverage: true })).toEqual({ output: { ok: true } });
    }
  });

  it('is stopped with its children when asked, even if they ignore it', async () => {
    const t = setup([{ messages: [], hang: true }]);
    const controller = new AbortController();
    const running = t.run({}, controller.signal);
    await until(() => t.events.length > 0);
    const pids = t.calls()[0]?.pids ?? [];
    expect(pids.map(isAlive)).toEqual([true, true]);
    controller.abort();
    await expect(running).rejects.toMatchObject({ kind: 'CANCELLED' });
    await until(() => !pids.some(isAlive));
  });

  it('does not start when the engine refuses, or the run was stopped before', async () => {
    const t = setup([claudeAnswer({})]);
    const reason = new Error('paused');
    const onSpawn = () => {
      throw reason;
    };
    await expect(t.run({ onSpawn })).rejects.toBe(reason);
    await expect(t.run({}, AbortSignal.abort())).rejects.toMatchObject({ kind: 'CANCELLED' });
    expect(t.calls()).toEqual([]);
  });

  it('does not start without the sandbox', async () => {
    const wrap = () => Promise.reject(new SandboxError('bwrap is missing'));
    const t = setup([claudeAnswer({})], { sandbox: { ...makeOpenSandbox(), wrap } });
    await expect(t.run()).rejects.toMatchObject({
      kind: 'SANDBOX_UNAVAILABLE',
      message: 'bwrap is missing',
    });
    expect(t.calls()).toEqual([]);
  });

  it('says so when the sandbox cannot start the program', async () => {
    const stderr = 'bwrap: setting up uid map: Permission denied';
    const t = setup([{ noInit: true, messages: [], stderr, exit: 1 }]);
    await expect(t.run()).rejects.toMatchObject({ kind: 'SANDBOX_UNAVAILABLE' });
  });

  it('does not start at another address when the plan pays', async () => {
    const t = setup([claudeAnswer({})], { baseUrl: 'http://127.0.0.1:1' });
    await expect(t.run()).rejects.toMatchObject({ kind: 'CAPABILITY_MISSING' });
    expect(t.calls()).toEqual([]);
  });
});

const real = createSandboxRunner();
describe.skipIf(!real.check().ok && process.env['CI'] === undefined)('in the real sandbox', () => {
  it('a run works, and Claude itself can write only where it may', async () => {
    onTestFinished(() => real.close());
    const t = setup(
      [
        claudeAnswer({ ok: true }, [
          { name: 'Edit', input: { file_path: 'a.txt', old_string: 'old', new_string: 'new' } },
        ]),
      ],
      { sandbox: real },
    );
    // The stand-in keeps its log next to itself, which only an open sandbox allows.
    await expect(t.run({ access: 'workspace-write' })).rejects.toMatchObject({
      kind: 'PROVIDER_ERROR',
      message: expect.stringMatching(/EROFS|EPERM|read-only|not permitted/i) as string,
    });
    expect(readFileSync(join(t.workspace, 'a.txt'), 'utf8')).toBe('new');
  });
});
