import {
  type AgentEvent,
  agentOutputSchemas,
  type ProviderErrorKind,
  type ProviderHealth,
  ReviewResult,
  type UsageRecord,
} from '@reviewloop/contracts';
import { createEngineWith, MAX_TRANSCRIPT_CHARS } from '@reviewloop/core';
import { createPromptRenderer } from '@reviewloop/config';
import type { AgentRunRequest } from '@reviewloop/core/ports';
import {
  answer,
  createFakeProvider,
  failure,
  type FakeProviderOptions,
  type FakeStep,
} from '@reviewloop/provider-fake';
import { createRedactor } from '@reviewloop/security';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAgent } from '../../packages/core/src/engine/agent-stage.js';
import { commit, stopEvent } from '../../packages/core/src/engine/commit.js';
import { review } from '../../packages/core/test/finding-samples.js';
import { until } from '../support/clock.js';
import { FakeWorkspace } from '../support/engine/fake-workspace.js';
import { makeConfig, makeRequest, makeWorld } from '../support/engine/setup.js';

const MODEL = 'gpt-6.2-sol';
const never = new AbortController().signal;

/** Runs one initial review whose report must have the summary "good". */
async function setup(steps: FakeStep[], options: Partial<FakeProviderOptions> = {}, settings = '') {
  const world = makeWorld();
  const storage = world.open();
  const workspace = new FakeWorkspace(join(world.dataDir, 'worktrees'));
  const pin = workspace.commitRef('main', { 'a.ts': 'a' });
  const provider = createFakeProvider({
    script: ({ nth }) => steps[nth - 1] ?? failure('PROVIDER_ERROR', { message: 'too many calls' }),
    ...options,
  });
  let accepted: ReviewResult | undefined;
  let codes = 0;
  const engine = createEngineWith(
    {
      store: storage,
      workspace,
      checks: { sandbox: 'none', run: () => Promise.reject(new Error('unused')) },
      providers: { codex: provider },
      prompts: createPromptRenderer({ token: () => `code${++codes}` }),
      redactor: createRedactor({ TEST_SECRET: 'hunter2hunter2' }),
      clock: world.clock,
      ids: world.ids,
      engineId: 'e1',
      maxConcurrentJobs: 1,
    },
    {
      INITIAL_REVIEW: async (context, job) => {
        const worktree = job.worktreePath ?? '';
        const outcome = await runAgent(context, {
          stage: 'INITIAL_REVIEW',
          role: 'initialReview',
          worktree,
          before: await context.workspace.snapshot(worktree),
          access: 'read-only',
          timeoutMs: context.config.timeouts.review,
          context: 'CONTEXT',
          untrusted: [{ title: 'diff', content: 'DIFF' }],
          schema: ReviewResult,
          jsonSchema: agentOutputSchemas.review,
          check: (report) =>
            Promise.resolve(
              report.summary === 'good' ? { value: 1 } : { problems: ['summary: must be good'] },
            ),
        });
        accepted = outcome.report;
        commit(context, 'INITIAL_REVIEW', stopEvent('SETUP_FAILED', 'end of test'), {
          attempt: {
            id: outcome.attemptId,
            result: { status: 'SUCCEEDED', servedModel: outcome.servedModel },
          },
        });
      },
    },
  );
  const { id } = engine.start(
    makeRequest(storage, world, { ...(settings !== '' && { config: makeConfig(settings) }) }),
  );
  const { path } = await workspace.prepare({ jobId: id, rootPath: '/', sourceCommit: pin });
  storage.jobs.update(
    id,
    1,
    {
      state: 'INITIAL_REVIEW',
      sourceCommit: pin,
      baseCommit: pin,
      mergeBase: pin,
      worktreePath: path,
    },
    1,
  );
  return {
    world,
    storage,
    engine,
    provider,
    path,
    workspace,
    jobId: id,
    accepted: () => accepted,
    run: () => engine.run(never, { untilIdle: true }),
    job: () => storage.jobs.get(id),
    attempts: () => storage.attempts.listByJob(id),
  };
}
const good = answer(review({ summary: 'good' }));
const bad = answer(review({ summary: 'bad' }));
const usage: UsageRecord = {
  model: MODEL,
  inputTokens: 5,
  cachedInputTokens: null,
  outputTokens: 1,
  providerCostEstimateUsd: null,
  raw: {},
};
const session: AgentEvent = { kind: 'session', sessionId: 's1' };

describe('a successful run', () => {
  it('records exactly what was asked, of whom, and what was used', async () => {
    const events: AgentEvent[] = [
      session,
      { kind: 'servedModel', model: MODEL },
      { kind: 'usage', usage },
    ];
    const t = await setup([{ ...good, events }]);
    await t.run();
    const [attempt] = t.attempts();
    expect(t.attempts()).toHaveLength(1);
    expect(attempt).toMatchObject({
      status: 'SUCCEEDED',
      provider: 'fake',
      requestedModel: MODEL,
      servedModel: MODEL,
      effort: 'medium',
      authMode: 'subscription',
      pid: null,
    });
    const prompt = t.storage.artifacts.get(attempt?.inputSha256 ?? '').toString();
    expect(prompt).toContain('# Initial review');
    expect(prompt).toContain('# Rules that always apply');
    expect(prompt).toContain('CONTEXT');
    expect(t.storage.artifacts.info(attempt?.inputSha256 ?? '')).toMatchObject({ redacted: false });
    expect(t.storage.promptVersions.get(attempt?.promptVersionId ?? '')?.name).toBe(
      'initialReview',
    );
    expect(t.storage.agentRuns.usageByJob(t.jobId)).toMatchObject([usage]);
    expect(t.storage.agentRuns.sessionsByAttempt(attempt?.id ?? '')).toMatchObject([
      { externalId: 's1', provider: 'fake' },
    ]);
    expect(t.provider.calls).toMatchObject([
      { model: MODEL, access: 'read-only', workspace: t.path, billingMode: 'subscription' },
    ]);
  });
});

describe('an invalid report', () => {
  const repairOf = (call: AgentRunRequest | undefined) => call?.repair;

  it.each<[string, FakeStep, string]>([
    ['text', answer('sorry'), 'report: '],
    ['a wrong shape', answer({ verdict: 'MAYBE' }), 'verdict: '],
    ['a contradiction', bad, 'summary: must be good'],
  ])('(%s) is corrected in the same session', async (_, first, problem) => {
    const t = await setup([{ ...first, events: [session] }, good]);
    await t.run();
    expect(t.accepted()?.summary).toBe('good');
    expect(t.attempts()).toMatchObject([{ status: 'SUCCEEDED' }]);
    const repair = repairOf(t.provider.calls[1]);
    expect(repair?.sessionId).toBe('s1');
    expect(repair?.errors.join('\n')).toContain(problem);
  });

  it('is corrected with a full new call when sessions cannot continue', async () => {
    const t = await setup([{ ...bad, events: [session] }, bad, good], {
      capabilities: { resume: false },
    });
    await t.run();
    expect(t.accepted()?.summary).toBe('good');
    const [first, second, third] = t.provider.calls.map((call) => call.prompt.task);
    expect(repairOf(t.provider.calls[1])).toBeUndefined();
    expect(second).toContain('summary: must be good');
    expect(second?.startsWith(first ?? 'x')).toBe(true);
    // Corrections do not pile up.
    expect(third).toBe(second);
  });

  it('stops the job after two corrections', async () => {
    const t = await setup([bad, bad, bad, good]);
    await t.run();
    expect(t.accepted()).toBeUndefined();
    expect(t.provider.calls).toHaveLength(3);
    expect(t.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'INVALID_AGENT_OUTPUT' });
    expect(t.attempts()).toMatchObject([{ status: 'FAILED', errorCode: 'INVALID_AGENT_OUTPUT' }]);
  });
});

describe('the transcript', () => {
  const say = (text: string): AgentEvent => ({ kind: 'message', text });
  const read = (t: Awaited<ReturnType<typeof setup>>) => {
    const sha256 = t.attempts()[0]?.transcriptSha256 ?? '';
    return {
      text: new TextDecoder().decode(t.storage.artifacts.get(sha256)),
      info: t.storage.artifacts.info(sha256),
    };
  };

  it('keeps what the agent said and did, without secrets', async () => {
    const events: AgentEvent[] = [
      say('The password is hunter2hunter2.'),
      { kind: 'tool', name: 'Read', summary: 'src/app.ts' },
      { kind: 'warning', message: 'slow' },
    ];
    const t = await setup([{ ...good, events }]);
    await t.run();
    const { text, info } = read(t);
    expect(text).toBe(
      'The password is [redacted:environment].\n\n[Read] src/app.ts\n\n[warning] slow',
    );
    expect(info).toMatchObject({ kind: 'transcript', redacted: true, truncated: false });
  });

  it('is kept for a run that failed, and is limited in size', async () => {
    const long = say('x'.repeat(MAX_TRANSCRIPT_CHARS - 1));
    const t = await setup([{ ...failure('PROVIDER_ERROR'), events: [long, say('abc'), say('d')] }]);
    await t.run();
    const { text, info } = read(t);
    expect(text.endsWith('x\n\na')).toBe(true);
    expect(info).toMatchObject({ truncated: true });
  });
});

describe('a provider failure', () => {
  // TRANSIENT is tried again: see retries.test.ts.
  const expected: Record<Exclude<ProviderErrorKind, 'TRANSIENT'>, string> = {
    NOT_AUTHENTICATED: 'NOT_AUTHENTICATED',
    AUTH_MODE_MISMATCH: 'AUTH_MODE_MISMATCH',
    PAID_OVERAGE_DETECTED: 'PAID_OVERAGE_DETECTED',
    RATE_LIMITED: 'RATE_LIMITED',
    MODEL_UNAVAILABLE: 'MODEL_UNAVAILABLE',
    EFFORT_UNSUPPORTED: 'EFFORT_UNSUPPORTED',
    MODEL_SUBSTITUTED: 'MODEL_SUBSTITUTED',
    PROVIDER_REFUSED: 'PROVIDER_REFUSED',
    INVALID_AGENT_OUTPUT: 'INVALID_AGENT_OUTPUT',
    TIMEOUT: 'PROVIDER_ERROR',
    CANCELLED: 'PROVIDER_ERROR',
    CAPABILITY_MISSING: 'CAPABILITY_MISSING',
    SANDBOX_UNAVAILABLE: 'SANDBOX_UNAVAILABLE',
    POLICY_VIOLATION: 'POLICY_VIOLATION',
    PROVIDER_ERROR: 'PROVIDER_ERROR',
  };

  it.each(Object.entries(expected))(
    '%s stops the job, without another try',
    async (kind, reason) => {
      const t = await setup([
        {
          ...failure(kind as ProviderErrorKind, { message: 'why', resetsAt: 77 }),
          events: [{ kind: 'usage', usage }],
        },
        good,
      ]);
      await t.run();
      expect(t.provider.calls).toHaveLength(1);
      expect(t.job()).toMatchObject(
        kind === 'RATE_LIMITED'
          ? {
              state: 'RATE_LIMITED',
              retryAt: t.world.clock.now() + 60_000,
              resumeState: 'INITIAL_REVIEW',
            }
          : { state: 'BLOCKED', reasonCode: reason, reasonDetail: 'why' },
      );
      expect(t.attempts()).toMatchObject([
        { status: 'FAILED', errorCode: kind, errorDetail: 'why' },
      ]);
      expect(t.storage.agentRuns.usageByJob(t.jobId)).toHaveLength(1);
    },
  );

  it.each<[string, AgentEvent]>([
    ['MODEL_SUBSTITUTED', { kind: 'servedModel', model: 'other' }],
    [
      'PAID_OVERAGE_DETECTED',
      { kind: 'rateLimit', limited: false, resetsAt: null, usingPaidOverage: true },
    ],
  ])('%s ends the run at once', async (reason, event) => {
    const t = await setup([{ answer: 'hang', events: [event] }]);
    await t.run();
    expect(t.job()).toMatchObject({ state: 'BLOCKED', reasonCode: reason });
  });

  it('does not accept a good answer of another model', async () => {
    const t = await setup([{ ...good, events: [{ kind: 'servedModel', model: 'other' }] }]);
    await t.run();
    expect(t.accepted()).toBeUndefined();
    expect(t.job()).toMatchObject({ reasonCode: 'MODEL_SUBSTITUTED' });
  });

  it('a run that takes too long is stopped', async () => {
    const t = await setup([{ answer: 'hang' }], {}, 'timeouts: { review: 2m }');
    const running = t.run();
    await until(() => t.provider.calls.length === 1);
    await t.world.clock.pass(125_000);
    await running;
    expect(t.job()).toMatchObject({
      state: 'BLOCKED',
      reasonCode: 'PROVIDER_ERROR',
      reasonDetail: 'the initialReview agent took longer than 120 seconds',
    });
  });
});

describe('the check before a run', () => {
  const cases: [string, Partial<ProviderHealth>, string][] = [
    ['not installed', { installed: false }, 'CAPABILITY_MISSING'],
    ['logged out', { login: 'LOGGED_OUT' }, 'NOT_AUTHENTICATED'],
    ['a login it does not know', { login: 'AMBIGUOUS' }, 'AUTH_AMBIGUOUS'],
    ['no billing mode', { billingMode: null }, 'AUTH_AMBIGUOUS'],
    ['API billing instead of the plan', { billingMode: 'apiKey' }, 'AUTH_MODE_MISMATCH'],
    ['a missing model', { models: [{ id: 'other', efforts: ['medium'] }] }, 'MODEL_UNAVAILABLE'],
    ['a missing effort', { models: [{ id: MODEL, efforts: ['low'] }] }, 'EFFORT_UNSUPPORTED'],
  ];
  it.each(cases)('stops for %s and calls no model', async (_, health, reason) => {
    const t = await setup([good], { health: () => health });
    await t.run();
    expect(t.provider.calls).toEqual([]);
    expect(t.job()).toMatchObject({ state: 'BLOCKED', reasonCode: reason });
  });

  it('refuses the plan login when API billing is configured', async () => {
    const t = await setup([good], {}, 'providers: { codex: { billingMode: apiKey } }');
    await t.run();
    expect(t.job()).toMatchObject({ reasonCode: 'AUTH_MODE_MISMATCH' });
  });
});

describe('a read-only agent', () => {
  it('that writes a file breaks the rules, however good its report is', async () => {
    const t = await setup([
      {
        ...good,
        edit: (dir) => {
          writeFileSync(join(dir, 'new.ts'), 'x');
        },
      },
    ]);
    await t.run();
    expect(t.accepted()).toBeUndefined();
    expect(t.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'POLICY_VIOLATION' });
  });

  it('that commits breaks the rules too', async () => {
    const t = await setup([
      {
        ...good,
        edit: (dir) => {
          t.workspace.commitIn(dir);
        },
      },
    ]);
    await t.run();
    expect(t.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'POLICY_VIOLATION' });
  });
});
