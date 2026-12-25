import { agentOutputSchemas } from '@reviewloop/contracts';
import type { AgentRunRequest } from '@reviewloop/core/ports';
import { createCodexAdapter } from '@reviewloop/provider-codex';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { until } from '../support/clock.js';
import { startOpenAi, type Step } from './mock-server.js';
import { DUMMY_KEY, makePlace, makeRequest } from './setup.js';

const never = new AbortController().signal;

async function setup(steps: readonly Step[], change: Partial<AgentRunRequest> = {}) {
  const server = await startOpenAi(steps);
  const place = makePlace();
  const adapter = createCodexAdapter({
    env: {
      PATH: process.env['PATH'],
      HOME: place.home,
      CODEX_HOME: place.home,
      CODEX_API_KEY: DUMMY_KEY,
    },
    redact: String,
    now: Date.now,
    baseUrl: `${server.url}/v1`,
    killAfterMs: 500,
  });
  const { request, sink, ...rest } = makeRequest(place.workspace, change);
  const run = (signal = never) => adapter.run(request, sink, signal);
  return { ...place, ...rest, adapter, server, run };
}

describe('the real Codex program', () => {
  it('sends the chosen model, effort, instructions and schema', async () => {
    const t = await setup([{ text: '{"ok":true}' }], {
      outputSchema: agentOutputSchemas.review,
    });
    expect(await t.run()).toEqual({ output: { ok: true } });
    expect(t.server.headers[0]?.['authorization']).toBe(`Bearer ${DUMMY_KEY}`);
    const [sent] = t.server.requests;
    expect(sent).toMatchObject({
      model: 'test-model',
      reasoning: { effort: 'high' },
      text: { format: { type: 'json_schema', schema: { type: 'object' } } },
    });
    const all = JSON.stringify(sent);
    for (const text of ['THE SYSTEM PROMPT', 'THE TASK', 'findings']) expect(all).toContain(text);
    // Instructions that come with the repository are not followed.
    expect(all).not.toContain('INJECTED');
    expect(t.events).toContainEqual(expect.objectContaining({ kind: 'session' }));
    expect(t.events).toContainEqual(expect.objectContaining({ kind: 'usage' }));
    expect(t.isRunning()).toBe(false);
  });

  it('lets the agent read the worktree and its history, and nothing else', async () => {
    const place = 'cat inside.txt; git log --format=%s; echo x > new.txt; cat';
    const t = await setup([
      {
        tool: 'exec_command',
        // Apple's git can need many seconds in the sandbox. By default Codex waits for only ten.
        input: { cmd: `${place} ../../secret.txt; echo THE END`, yield_time_ms: 30_000 },
      },
      { text: '{"ok":true}' },
    ]);
    await t.run();
    const [, second] = t.server.requests;
    const output = JSON.stringify(
      (second?.['input'] as { type: string }[]).filter(({ type }) => type.endsWith('_output')),
    );
    expect(output).toContain('INSIDE');
    expect(output).toContain('COMMITTED');
    expect(output).toContain('THE END');
    expect(output).not.toContain('OUTSIDE');
    expect(existsSync(join(t.workspace, 'new.txt'))).toBe(false);
  });

  it('leaves no process behind when stopped', async () => {
    const t = await setup(['hang']);
    const controller = new AbortController();
    const running = t.run(controller.signal);
    running.catch(() => undefined);
    await until(() => t.server.requests.length > 0);
    expect(t.isRunning()).toBe(true);
    controller.abort();
    await expect(running).rejects.toMatchObject({ kind: 'CANCELLED' });
    expect(t.isRunning()).toBe(false);
  });

  it.each([
    [401, 'invalid_api_key', 'NOT_AUTHENTICATED'],
    [404, 'model_not_found', 'MODEL_UNAVAILABLE'],
  ])('reports the status %i as an error', async (status, code, kind) => {
    const message = status === 404 ? 'The model `test-model` does not exist' : 'Incorrect API key';
    const t = await setup([{ status, body: { error: { message, type: 'x', code } } }]);
    await expect(t.run()).rejects.toMatchObject({ kind });
  });

  it('says that nobody is logged in, and which models it knows', async () => {
    const t = await setup([]);
    const health = await t.adapter.checkHealth('subscription', never);
    expect(health).toMatchObject({ installed: true, login: 'LOGGED_OUT' });
    expect(health.version).toMatch(/^\d+\.\d+/);
    expect(health.models?.length).toBeGreaterThan(0);
    expect(t.server.requests).toEqual([]);
  });
});
