import { type AgentEvent, type Remedy, WORK_STATES } from '@reviewloop/contracts';
import { EngineError } from '@reviewloop/core';
import { answer, failure } from '@reviewloop/provider-fake';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { until } from '../support/clock.js';
import { type Behavior, planOf, question, reviewOf } from '../support/engine/agents.js';
import {
  CHECKS,
  createHarness,
  expectReady,
  type Harness,
  type HarnessOptions,
  NO_FINAL,
} from '../support/engine/harness.js';

const BUG = { 'src/app.ts': 'BUG leak' };
const USER = { actor: 'ada', client: 'cli' } as const;
const RETRY = { kind: 'RETRY' } as const;

const codeOf = (run: () => unknown): string => {
  try {
    run();
    return 'no error';
  } catch (error) {
    if (error instanceof EngineError) return error.code;
    throw error;
  }
};

/**
 * Runs a scenario that needs every stage, and calls `act` at the moment a stage has started its
 * work, that is, with an active attempt and the agent or check about to give its result.
 */
async function interruptIn(stage: string, act: (h: Harness) => void): Promise<Harness> {
  let done = false;
  const at = (h: Harness): void => {
    if (done || h.job().state !== stage) return;
    done = true;
    act(h);
  };
  const hook: Behavior[keyof Behavior] = () => {
    at(h);
    return undefined;
  };
  const h: Harness = createHarness({
    files: BUG,
    settings: `${CHECKS}\nagents: { finalVerification: { policy: always } }`,
    checks: () => {
      at(h);
      return undefined;
    },
    agents: {
      initialReview: hook,
      planning: hook,
      implementation: hook,
      followUp: hook,
      finalVerification: hook,
    },
  });
  // Stages without an agent or a check: act when they ask for the time or Git.
  const { resolvePins, prepare } = h.workspace;
  h.workspace.resolvePins = async (refs) => {
    const pins = await resolvePins(refs);
    at(h);
    return pins;
  };
  h.workspace.prepare = async (request) => {
    const result = await prepare(request);
    at(h);
    return result;
  };
  const health = h.provider.checkHealth.bind(h.provider);
  h.provider.checkHealth = async (configured, signal) => {
    const report = await health(configured, signal);
    at(h);
    return report;
  };
  await h.run();
  expect(done).toBe(true);
  return h;
}

describe.each(WORK_STATES)('in %s', (stage) => {
  it('pause drops the result, and resume repeats the stage', async () => {
    const h = await interruptIn(stage, ({ engine, jobId }) => {
      engine.pause(jobId);
    });
    expect(h.job()).toMatchObject({ state: 'PAUSED', resumeState: stage });
    const attempts = h.storage.attempts.listByJob(h.jobId);
    expect(attempts.at(-1)).toMatchObject({ stage, status: 'CANCELLED' });
    expect(attempts.filter((a) => a.stage === stage && a.status === 'SUCCEEDED')).toEqual([]);
    h.engine.resume(h.jobId);
    await h.run();
    expectReady(h);
    expect(h.storage.checkpoints.listByJob(h.jobId)).toHaveLength(1);
  });

  it('cancel ends the job for good', async () => {
    const h = await interruptIn(stage, ({ engine, jobId }) => {
      engine.cancel(jobId);
    });
    expect(h.job()).toMatchObject({ state: 'CANCELLED' });
    expect(h.job().finishedAt).not.toBeNull();
    expect(h.storage.attempts.active(h.jobId)).toBeUndefined();
    for (const act of ['pause', 'resume', 'cancel'] as const) {
      expect(codeOf(() => h.engine[act](h.jobId))).toBe('ILLEGAL_TRANSITION');
    }
  });
});

describe('pause', () => {
  it('stops an agent that never answers, and a quick resume waits for it to end', async () => {
    const h = createHarness({
      agents: { initialReview: ({ nth }) => (nth === 1 ? { answer: 'hang' } : undefined) },
    });
    const running = h.run();
    await until(() => h.provider.calls.length === 1);
    h.engine.pause(h.jobId);
    h.engine.resume(h.jobId);
    await running;
    expectReady(h);
    expect(h.roles()).toEqual(['initialReview', 'initialReview']);
  });

  it('of a queued job lets it queue again', async () => {
    const h = createHarness();
    h.engine.pause(h.jobId);
    expect(await h.run()).toMatchObject({ state: 'PAUSED', resumeState: 'QUEUED' });
    expect(h.engine.resume(h.jobId)).toMatchObject({ state: 'QUEUED' });
    await h.run();
    expectReady(h);
  });

  it('saves what the implementer had changed, and starts from the last checkpoint', async () => {
    const h: Harness = createHarness({
      files: BUG,
      agents: {
        implementation: ({ nth, request }) => {
          if (nth > 1) return undefined;
          writeFileSync(join(request.workspace, 'src/app.ts'), 'half done');
          h.engine.pause(h.jobId);
          return { answer: 'hang' };
        },
      },
    });
    await h.run();
    h.engine.resume(h.jobId);
    await h.run();
    expectReady(h);
    const event = h.storage.events
      .listAfter({ seq: 0, jobId: h.jobId, limit: 99 })
      .find((e) => e.type === 'CHANGES_DISCARDED');
    expect(h.storage.artifacts.get(String(event?.payload['sha256'])).toString()).toContain(
      '+half done',
    );
  });

  it('drops the retry of a rate limited job', async () => {
    const h = createHarness({
      agents: {
        initialReview: ({ nth }) =>
          nth === 1 ? failure('RATE_LIMITED', { resetsAt: 99 }) : undefined,
      },
    });
    expect(await h.run()).toMatchObject({ state: 'RATE_LIMITED', retryAt: 99 });
    expect(h.engine.pause(h.jobId)).toMatchObject({
      state: 'PAUSED',
      resumeState: 'INITIAL_REVIEW',
      retryAt: null,
    });
    h.engine.resume(h.jobId);
    await h.run();
    expectReady(h);
  });
});

describe('resume of a blocked job', () => {
  const blocked = async (more: HarnessOptions = {}) => {
    const h = createHarness({
      agents: {
        initialReview: ({ nth }) => (nth === 1 ? failure('PROVIDER_REFUSED') : undefined),
      },
      ...more,
    });
    expect(await h.run()).toMatchObject({ state: 'BLOCKED' });
    return h;
  };

  it('needs a remedy that fits the reason', async () => {
    const h = await blocked();
    const raise = { kind: 'RAISE_LIMIT', limit: 'maxIterations', value: 9 } as const;
    expect(codeOf(() => h.engine.resume(h.jobId))).toBe('REMEDY_REQUIRED');
    expect(codeOf(() => h.engine.resume(h.jobId, raise))).toBe('ILLEGAL_TRANSITION');
    expect(codeOf(() => h.engine.resume(h.jobId, { kind: 'ALLOW_OVERAGE' }))).toBe(
      'ILLEGAL_TRANSITION',
    );
    expect(h.storage.approvals.listByJob(h.jobId)).toEqual([]);
    expect(h.job().state).toBe('BLOCKED');
  });

  it('goes on with paid overage only when the user allows it, and for the whole job', async () => {
    const overage: AgentEvent = {
      kind: 'rateLimit',
      limited: false,
      resetsAt: null,
      usingPaidOverage: true,
    };
    const h = createHarness({
      agents: {
        initialReview: (call) => ({ ...answer(reviewOf(call)), events: [overage] }),
      },
    });
    expect(await h.run()).toMatchObject({ reasonCode: 'PAID_OVERAGE_DETECTED' });
    h.engine.resume(h.jobId, RETRY);
    expect(await h.run()).toMatchObject({ reasonCode: 'PAID_OVERAGE_DETECTED' });
    expect(h.provider.calls.map((c) => c.allowPaidOverage)).toEqual([false, false]);

    h.engine.resume(h.jobId, { kind: 'ALLOW_OVERAGE' }, { actor: 'ada', client: 'cli' });
    await h.run();
    expectReady(h);
    expect(h.provider.calls.slice(2).every((c) => c.allowPaidOverage)).toBe(true);
    expect(h.storage.approvals.listByJob(h.jobId)).toMatchObject([
      { kind: 'PAID_OVERAGE', status: 'GRANTED', actor: 'ada' },
    ]);
  });

  it('does not change the model of a job', async () => {
    const h = createHarness({
      agents: { initialReview: () => failure('MODEL_UNAVAILABLE') },
    });
    await h.run();
    const change = { kind: 'CHANGE_MODEL', role: 'initialReview', model: 'x', effort: 'low' };
    expect(() => h.engine.resume(h.jobId, change as Remedy)).toThrow(/start a new job/);
    expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'MODEL_UNAVAILABLE' });
  });

  it('passes guidance of the user on to later agents, as something to trust', async () => {
    const h = await blocked();
    h.engine.resume(h.jobId, { ...RETRY, guidance: 'look at the tokens' });
    await h.run();
    expectReady(h);
    const task = h.provider.calls[1]?.prompt.task ?? '';
    expect(task.indexOf('look at the tokens')).toBeGreaterThan(0);
    expect(task.indexOf('look at the tokens')).toBeLessThan(task.indexOf('BEGIN UNTRUSTED'));
  });

  it('continues with a higher limit', async () => {
    const h = await blocked({
      files: { 'src/app.ts': 'BUG one' },
      settings: `${CHECKS}\n${NO_FINAL}\nworkflow: { maxIterations: 1 }`,
      agents: {
        implementation: ({ nth, request }) =>
          nth === 1
            ? {
                edit: () => {
                  writeFileSync(join(request.workspace, 'src/app.ts'), 'BUG two');
                },
                answer: {
                  output: {
                    schemaVersion: '1.0',
                    outcome: 'DONE',
                    addressed: [{ findingId: 'F1', summary: '' }],
                    changedFiles: [],
                    testsAdded: [],
                    deviations: [],
                    remaining: [],
                    questions: [],
                  },
                },
              }
            : undefined,
      },
    });
    expect(h.job().reasonCode).toBe('MAX_ITERATIONS');
    h.engine.resume(h.jobId, { kind: 'RAISE_LIMIT', limit: 'maxIterations', value: 2 });
    await h.run();
    expectReady(h);
    expect(h.job()).toMatchObject({ iteration: 2, limits: { maxIterations: 2 } });
  });
});

describe('answers', () => {
  const asks = async (questions = [question()]) => {
    const h = createHarness({
      files: BUG,
      agents: {
        planning: (call) =>
          call.nth === 1
            ? answer(planOf(call, () => 'NEEDS_CLARIFICATION', { questions }))
            : undefined,
      },
    });
    await h.run();
    const ids = h.storage.questions.listByJob(h.jobId).map((q) => q.id);
    return { h, ids };
  };
  const about = question({ findingId: 'F1' });

  it('reach the next agent, and the job goes on in the same stage', async () => {
    const { h, ids } = await asks([about]);
    expect(h.job()).toMatchObject({ state: 'AWAITING_HUMAN_INPUT', resumeState: 'PLANNING' });
    expect(h.findings()).toEqual([['leak', 'NEEDS_INPUT']]);
    const job = h.engine.answer(ids[0] ?? '', { choiceId: 'long', text: 'as agreed' }, USER);
    expect(job.state).toBe('PLANNING');
    await h.run();
    expectReady(h);
    const task = h.provider.calls[2]?.prompt.task ?? '';
    const [trusted = ''] = task.split('BEGIN UNTRUSTED');
    expect(trusted).toContain('- token-lifetime: option 2 of the question below. as agreed');
    // The words of the agent stay in the untrusted part.
    expect(trusted).not.toContain('Fewer logins');
    expect(task).toContain('2: A week. Fewer logins');
  });

  it('must all be there before the job goes on', async () => {
    const { h, ids } = await asks([
      about,
      question({ topicKey: 'second' }),
      question({ topicKey: 'optional', blocking: false }),
    ]);
    const [first = '', second = ''] = ids;
    expect(h.engine.answer(first, { text: 'x' }, USER).state).toBe('AWAITING_HUMAN_INPUT');
    expect(await h.run()).toMatchObject({ state: 'AWAITING_HUMAN_INPUT' });
    expect(h.engine.answer(second, { choiceId: 'short' }, USER).state).toBe('PLANNING');
  });

  it('are refused when they do not fit', async () => {
    const { h, ids } = await asks([about]);
    const [id = ''] = ids;
    expect(codeOf(() => h.engine.answer('qst_none', { text: 'x' }, USER))).toBe('NOT_FOUND');
    expect(codeOf(() => h.engine.answer(id, {}, USER))).toBe('INVALID_ANSWER');
    expect(codeOf(() => h.engine.answer(id, { choiceId: 'never' }, USER))).toBe('INVALID_ANSWER');
    h.engine.answer(id, { text: 'x' }, USER);
    expect(codeOf(() => h.engine.answer(id, { text: 'y' }, USER))).toBe('ALREADY_ANSWERED');
    h.engine.cancel(h.jobId);
    expect(codeOf(() => h.engine.answer(id, { text: 'y' }, USER))).toBe('ILLEGAL_TRANSITION');
  });

  it('are not asked for twice: the agent has to use the one it got', async () => {
    const h = createHarness({
      agents: {
        initialReview: (call) =>
          call.nth <= 2
            ? answer(reviewOf(call, { verdict: 'NEEDS_INPUT', questions: [question()] }))
            : undefined,
      },
    });
    await h.run();
    const [asked] = h.storage.questions.listByJob(h.jobId);
    h.engine.answer(asked?.id ?? '', { text: 'an hour' }, USER);
    await h.run();
    expectReady(h);
    expect(h.storage.questions.listByJob(h.jobId)).toHaveLength(1);
    expect(h.provider.calls[2]?.prompt.task).toContain('the user already answered this');
  });
});

describe('accept', () => {
  it('ends a ready job', async () => {
    const h = createHarness();
    await expect(h.engine.accept(h.jobId)).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    await h.run();
    expect(await h.engine.accept(h.jobId)).toMatchObject({ state: 'COMPLETED' });
    expect(h.job().finishedAt).not.toBeNull();
  });

  it('refuses a result whose branch moved after the check', async () => {
    const h = createHarness();
    await h.run();
    h.workspace.commitRef('main', { 'src/app.ts': 'newer' }, 'main');
    expect(await h.engine.accept(h.jobId)).toMatchObject({
      state: 'STALE',
      resumeState: 'FINAL_VERIFICATION',
    });
  });
});
