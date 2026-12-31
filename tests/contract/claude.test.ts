import { agentOutputSchemas } from '@reviewloop/contracts';
import { type AgentRunRequest, ProviderError } from '@reviewloop/core/ports';
import { createClaudeAdapter } from '@reviewloop/provider-claude';
import { createSandboxRunner } from '@reviewloop/security';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { until } from '../support/clock.js';
import { startAnthropic, type Step } from './mock-server.js';
import { DUMMY_KEY, makePlace, makeRequest } from './setup.js';

const never = new AbortController().signal;
const sandbox = createSandboxRunner();
afterAll(() => sandbox.close());

async function setup(steps: readonly Step[], change: Partial<AgentRunRequest> = {}) {
  const server = await startAnthropic(steps);
  const place = makePlace();
  const adapter = createClaudeAdapter({
    env: {
      PATH: process.env['PATH'],
      HOME: place.home,
      CLAUDE_CONFIG_DIR: join(place.home, 'claude'),
      ANTHROPIC_API_KEY: DUMMY_KEY,
    },
    sandbox,
    redact: String,
    now: Date.now,
    baseUrl: server.url,
    killAfterMs: 500,
  });
  const { request, sink, ...rest } = makeRequest(place.workspace, {
    role: 'planning',
    model: 'claude-opus-5-5',
    ...change,
  });
  const run = (signal = never) => adapter.run(request, sink, signal);
  return { ...place, ...rest, adapter, server, run };
}
const REPORT: Step = { tool: 'StructuredOutput', input: { ok: true } };

/** With its message, so that a surprise in CI explains itself. */
const failureOf = async (run: Promise<unknown>): Promise<string> => {
  const error: unknown = await run.catch((reason: unknown) => reason);
  return error instanceof ProviderError ? `${error.kind} ${error.message}` : 'no ProviderError';
};

/** The answers of the tools, as the model gets them. */
const toolResults = (request: Record<string, unknown> | undefined): string[] =>
  (request?.['messages'] as { content: unknown }[])
    .flatMap(({ content }) => (Array.isArray(content) ? (content as { type: string }[]) : []))
    .filter(({ type }) => type === 'tool_result')
    .map((result) => JSON.stringify(result));

// Claude can find the login of a session that it runs in, for example in a cloud container. The
// key and the address set above keep that from being used, but a machine without one is safer.
describe.skipIf(process.env['CI'] === undefined)('the real Claude program', () => {
  it('sends the chosen model, effort, instructions, tools and schema', async () => {
    const t = await setup([REPORT]);
    expect(await t.run()).toEqual({ output: { ok: true } });
    expect(t.server.headers[0]?.['x-api-key']).toBe(DUMMY_KEY);
    const [sent] = t.server.requests;
    expect(sent).toMatchObject({ model: 'claude-opus-5-5', output_config: { effort: 'high' } });
    const tools = (sent?.['tools'] as { name: string }[]).map(({ name }) => name);
    expect(tools.sort()).toEqual(['Glob', 'Grep', 'Read', 'StructuredOutput']);
    const all = JSON.stringify(sent);
    for (const text of ['THE SYSTEM PROMPT', 'THE TASK']) expect(all).toContain(text);
    // Instructions that come with the repository are not followed.
    expect(all).not.toContain('INJECTED');
    expect(t.events).toContainEqual({ kind: 'servedModel', model: 'claude-opus-5-5' });
    expect(t.events).toContainEqual(expect.objectContaining({ kind: 'usage' }));
    expect(t.isRunning()).toBe(false);
  });

  it.each(['plan', 'implementation'] as const)('sends the whole schema of a %s', async (name) => {
    const outputSchema = agentOutputSchemas[name];
    const body = { type: 'error', error: { type: 'authentication_error', message: 'invalid key' } };
    const t = await setup([{ status: 401, body }], { outputSchema });
    expect(await failureOf(t.run())).toMatch(/^NOT_AUTHENTICATED/);
    const tools = t.server.requests[0]?.['tools'] as { name: string; input_schema: object }[];
    const report = tools.find((tool) => tool.name === 'StructuredOutput');
    expect(report?.input_schema).toMatchObject({ properties: outputSchema.properties });
  });

  it('lets the implementer use only its tools, and only in the worktree', async () => {
    const place = makePlace();
    const t = await setup(
      [
        { tool: 'Read', input: { file_path: 'inside.txt' } },
        { tool: 'Read', input: { file_path: place.secret } },
        { tool: 'Write', input: { file_path: 'new.txt', content: 'NEW' } },
        { tool: 'Write', input: { file_path: join(place.home, 'evil'), content: 'x' } },
        { tool: 'Bash', input: { command: 'touch evil' } },
        REPORT,
      ],
      { access: 'workspace-write', role: 'implementation' },
    );
    expect(await t.run()).toEqual({ output: { ok: true } });
    const results = toolResults(t.server.requests.at(-1));
    expect(results[0]).toContain('INSIDE');
    expect(results.join()).not.toContain('OUTSIDE');
    expect(readFileSync(join(t.workspace, 'new.txt'), 'utf8')).toBe('NEW');
    expect(existsSync(join(place.home, 'evil'))).toBe(false);
    expect(existsSync(join(t.workspace, 'evil'))).toBe(false);
  });

  it('leaves no process behind when stopped', async () => {
    const t = await setup(['hang']);
    const controller = new AbortController();
    const running = t.run(controller.signal);
    await Promise.race([until(() => t.server.requests.length > 0, 20_000), running]);
    expect(t.isRunning()).toBe(true);
    controller.abort();
    await expect(running).rejects.toMatchObject({ kind: 'CANCELLED' });
    expect(t.isRunning()).toBe(false);
  });

  it('reports an unknown model as an error', async () => {
    const body = { type: 'error', error: { type: 'not_found_error', message: 'model: x' } };
    const t = await setup([{ status: 404, body }]);
    expect(await failureOf(t.run())).toMatch(/^MODEL_UNAVAILABLE/);
  });

  it('says that nobody is logged in', async () => {
    const t = await setup([]);
    expect(await t.adapter.checkHealth('subscription', never)).toMatchObject({
      installed: true,
      login: 'LOGGED_OUT',
    });
    expect(t.server.requests).toEqual([]);
  });

  it('knows the login by key, and lists models', async () => {
    const t = await setup([]);
    const health = await t.adapter.checkHealth('apiKey', never);
    expect(health).toMatchObject({ login: 'LOGGED_IN', billingMode: 'apiKey' });
    expect(health.models?.length).toBeGreaterThan(0);
    expect(t.server.requests).toEqual([]);
  });
});
