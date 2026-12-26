import {
  JobState,
  ReasonCode,
  type Remedy,
  SUSPENDED_STATES,
  TERMINAL_STATES,
  TransitionEvent,
  WORK_STATES,
} from '@reviewloop/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { section } from '../../contracts/test/design-doc.js';
import {
  type EventOf,
  type GatePass,
  type MachineEvent,
  type MachineJob,
  REMEDIES,
  remedyProblem,
  transition,
  TRANSITIONS,
} from '../src/index.js';

const HASH = 'c'.repeat(64);
const pass = { tree: 'a'.repeat(40), configHash: HASH } as GatePass;

/** For every event, facts that satisfy the guards of at least one transition. */
const events: { [T in TransitionEvent]: EventOf<T> } = {
  JOB_CLAIMED: { type: 'JOB_CLAIMED' },
  JOB_INITIALIZED: {
    type: 'JOB_INITIALIZED',
    pins: { sourceCommit: 's', baseCommit: 'b', mergeBase: 'm' },
    disclosureAccepted: true,
  },
  AUTH_VERIFIED: { type: 'AUTH_VERIFIED' },
  WORKTREE_READY: { type: 'WORKTREE_READY', branch: 'x', worktreePath: '/w', atSource: true },
  BASELINE_RECORDED: { type: 'BASELINE_RECORDED', missingRequiredChecks: 0 },
  REVIEW_ACCEPTED: { type: 'REVIEW_ACCEPTED', verdict: 'CHANGES_REQUIRED', unresolvedBlocking: 1 },
  PLAN_ACCEPTED: { type: 'PLAN_ACCEPTED', targets: 1, undecidedFindings: 0 },
  CHANGES_CAPTURED: { type: 'CHANGES_CAPTURED', unapprovedPaths: 0 },
  PLAN_INFEASIBLE: { type: 'PLAN_INFEASIBLE', earlierInIteration: 0 },
  CHECKS_RECORDED: { type: 'CHECKS_RECORDED', missingRequiredChecks: 0 },
  FINAL_REVIEW_ACCEPTED: { type: 'FINAL_REVIEW_ACCEPTED', verdict: 'CHANGES_REQUIRED' },
  GATE_PASSED: { type: 'GATE_PASSED', pass },
  REFS_MOVED: { type: 'REFS_MOVED' },
  RESULT_APPLIED: { type: 'RESULT_APPLIED' },
  RESULT_ACCEPTED: { type: 'RESULT_ACCEPTED' },
  QUESTION_RAISED: { type: 'QUESTION_RAISED', questionIds: ['q'] },
  QUESTIONS_ANSWERED: { type: 'QUESTIONS_ANSWERED', openBlockingQuestions: 0 },
  APPROVAL_REQUIRED: { type: 'APPROVAL_REQUIRED', approvalId: 'a' },
  APPROVAL_GRANTED: { type: 'APPROVAL_GRANTED', subjectUnchanged: true },
  APPROVAL_DENIED: { type: 'APPROVAL_DENIED' },
  PAUSE_REQUESTED: { type: 'PAUSE_REQUESTED' },
  RESUME_REQUESTED: { type: 'RESUME_REQUESTED' },
  RATE_LIMIT_HIT: { type: 'RATE_LIMIT_HIT', retryAt: 99 },
  RESET_REACHED: { type: 'RESET_REACHED' },
  STOP_RULE_HIT: { type: 'STOP_RULE_HIT', reason: 'PROVIDER_ERROR', detail: 'boom' },
  REMEDY_APPLIED: { type: 'REMEDY_APPLIED', remedy: { kind: 'RETRY' } },
  REFS_RESTORED: { type: 'REFS_RESTORED' },
  UNRECOVERABLE_ERROR: { type: 'UNRECOVERABLE_ERROR', detail: 'broken' },
  CANCEL_REQUESTED: { type: 'CANCEL_REQUESTED' },
};
const readyReview: MachineEvent = {
  type: 'REVIEW_ACCEPTED',
  verdict: 'READY_TO_MERGE',
  unresolvedBlocking: 0,
};
const emptyPlan: MachineEvent = { type: 'PLAN_ACCEPTED', targets: 0, undecidedFindings: 0 };
/** Transitions that need other facts than the ones above. */
const special: Record<string, MachineEvent> = {
  T07: readyReview,
  T09: emptyPlan,
  T13: readyReview,
};

const isSuspended = (state: JobState) => (SUSPENDED_STATES as readonly JobState[]).includes(state);
const isTerminal = (state: JobState) => (TERMINAL_STATES as readonly JobState[]).includes(state);

const job = (state: JobState, change: Partial<MachineJob> = {}): MachineJob => ({
  state,
  resumeState: isSuspended(state) ? 'PLANNING' : null,
  reasonCode: state === 'BLOCKED' ? 'PROVIDER_ERROR' : null,
  configHash: HASH,
  iteration: 1,
  limits: { maxIterations: 5 },
  ...change,
});

describe('the transition table', () => {
  it('is the one in the design document', () => {
    const NON_TERMINAL = JobState.options.filter((state) => !isTerminal(state));
    const statesIn = (cell: string): string[] => {
      const names = [...cell.matchAll(/`([A-Z_]+|resume_state)`/g)].map((m) => m[1] ?? '');
      if (cell.includes('any work state')) names.push(...WORK_STATES);
      if (cell.includes('any non-terminal state')) names.push(...NON_TERMINAL);
      return names.sort();
    };
    const documented = [
      ...section('## 2. Transitions', '### Block reasons').matchAll(
        /^\| (T\d\d) \| (.+?) → (.+?) \| (.+?) \|/gm,
      ),
    ].map(([, id, from = '', to = '', names = '']) => ({
      id,
      from: statesIn(from),
      to: statesIn(to),
      events: statesIn(names),
    }));
    expect(
      TRANSITIONS.map((rule) => ({
        id: rule.id,
        from: [...rule.from].sort(),
        to: [rule.to],
        events: [...rule.events].sort(),
      })),
    ).toEqual(documented);
  });

  it.each(TRANSITIONS.map((rule) => [rule.id, rule] as const))('%s happens', (id, rule) => {
    for (const from of rule.from) {
      for (const type of rule.events) {
        const result = transition(job(from), special[id] ?? events[type]);
        expect(result).toMatchObject({
          ok: true,
          id,
          to: rule.to === 'resume_state' ? 'PLANNING' : rule.to,
        });
      }
    }
  });

  it('rejects every other pair of state and event', () => {
    let rejected = 0;
    for (const state of JobState.options) {
      for (const type of TransitionEvent.options) {
        if (TRANSITIONS.some((r) => r.from.includes(state) && r.events.includes(type))) continue;
        expect(transition(job(state), events[type])).toMatchObject({ code: 'ILLEGAL_TRANSITION' });
        rejected += 1;
      }
    }
    expect(rejected).toBeGreaterThan(400);
  });
});

describe('preconditions', () => {
  it.each<[JobState, MachineEvent]>([
    ['INITIALIZING', { ...events.JOB_INITIALIZED, disclosureAccepted: false }],
    ['PREPARING_WORKTREE', { ...events.WORKTREE_READY, atSource: false }],
    ['BASELINE_VALIDATION', { ...events.BASELINE_RECORDED, missingRequiredChecks: 1 }],
    ['FOLLOW_UP_REVIEW', { ...readyReview, unresolvedBlocking: 1 }],
    ['PLANNING', { ...events.PLAN_ACCEPTED, undecidedFindings: 1 }],
    ['PLANNING', { ...emptyPlan, undecidedFindings: 1 }],
    ['IMPLEMENTING', { ...events.CHANGES_CAPTURED, unapprovedPaths: 1 }],
    ['IMPLEMENTING', { ...events.PLAN_INFEASIBLE, earlierInIteration: 1 }],
    ['VALIDATING', { ...events.CHECKS_RECORDED, missingRequiredChecks: 1 }],
    ['FINAL_VERIFICATION', { type: 'FINAL_REVIEW_ACCEPTED', verdict: 'READY_TO_MERGE' }],
    ['FINAL_VERIFICATION', { type: 'GATE_PASSED', pass: { ...pass, configHash: 'other' } }],
    ['PLANNING', { type: 'QUESTION_RAISED', questionIds: [] }],
    ['AWAITING_HUMAN_INPUT', { ...events.QUESTIONS_ANSWERED, openBlockingQuestions: 1 }],
    ['AWAITING_APPROVAL', { ...events.APPROVAL_GRANTED, subjectUnchanged: false }],
  ])('%s refuses %j', (state, event) => {
    expect(transition(job(state), event)).toMatchObject({ ok: false, code: 'GUARD_FAILED' });
  });

  it.each(['INITIAL_REVIEW', 'FOLLOW_UP_REVIEW', 'FINAL_VERIFICATION'] as const)(
    '%s cannot start another iteration after the last one',
    (state) => {
      const event =
        state === 'FINAL_VERIFICATION' ? events.FINAL_REVIEW_ACCEPTED : events.REVIEW_ACCEPTED;
      expect(transition(job(state, { iteration: 4 }), event)).toMatchObject({
        patch: { iteration: 5 },
        effects: [{ kind: 'OPEN_ITERATION' }],
      });
      expect(transition(job(state, { iteration: 5 }), event)).toMatchObject({
        code: 'GUARD_FAILED',
      });
    },
  );
});

describe('waiting and resuming', () => {
  it('returns to the exact state that was left', () => {
    for (const state of WORK_STATES) {
      const paused = transition(job(state), events.PAUSE_REQUESTED);
      if (!paused.ok) throw new Error(paused.message);
      expect(paused.patch.resumeState).toBe(state);
      const resumed = transition(
        job('PAUSED', { resumeState: paused.patch.resumeState ?? null }),
        events.RESUME_REQUESTED,
      );
      expect(resumed).toMatchObject({ to: state, patch: { resumeState: null } });
    }
    expect(transition(job('QUEUED'), events.PAUSE_REQUESTED)).toMatchObject({
      patch: { resumeState: 'QUEUED' },
    });
  });

  it('pauses a rate-limited job without losing its place', () => {
    const result = transition(job('RATE_LIMITED'), events.PAUSE_REQUESTED);
    expect(result).toMatchObject({ to: 'PAUSED', patch: { retryAt: null } });
    expect(result.ok && 'resumeState' in result.patch).toBe(false);
  });

  it('always checks a stale job at the gate again', () => {
    for (const state of ['FINAL_VERIFICATION', 'READY_TO_MERGE'] as const) {
      expect(transition(job(state), events.REFS_MOVED)).toMatchObject({
        patch: { resumeState: 'FINAL_VERIFICATION' },
      });
    }
  });

  it('keeps the reason of a block and clears it afterwards', () => {
    expect(transition(job('PLANNING'), events.STOP_RULE_HIT)).toMatchObject({
      patch: { reasonCode: 'PROVIDER_ERROR', reasonDetail: 'boom', resumeState: 'PLANNING' },
    });
    expect(transition(job('BLOCKED'), events.REMEDY_APPLIED)).toMatchObject({
      patch: { reasonCode: null, reasonDetail: null },
    });
  });
});

describe('remedies', () => {
  const problem = (reasonCode: ReasonCode, remedy: Remedy) =>
    remedyProblem({ reasonCode, limits: { maxIterations: 5 } }, remedy);

  it('exist for every reason', () => {
    expect(Object.keys(REMEDIES).sort()).toEqual([...ReasonCode.options].sort());
  });

  it('must raise the limit that was hit', () => {
    const raise = (limit: 'maxIterations' | 'maxFinalReviews', value: number) =>
      problem('MAX_ITERATIONS', { kind: 'RAISE_LIMIT', limit, value });
    expect(raise('maxIterations', 6)).toBeNull();
    expect(raise('maxIterations', 5)).not.toBeNull();
    expect(raise('maxFinalReviews', 6)).not.toBeNull();
    expect(problem('MAX_ITERATIONS', { kind: 'RETRY' })).not.toBeNull();
    const event = events.REMEDY_APPLIED;
    expect(
      transition(job('BLOCKED', { reasonCode: 'MAX_ITERATIONS' }), {
        ...event,
        remedy: { kind: 'RAISE_LIMIT', limit: 'maxIterations', value: 8 },
      }),
    ).toMatchObject({ ok: true, patch: { limits: { maxIterations: 8 } } });
  });

  it('must fit the reason', () => {
    expect(problem('PROVIDER_ERROR', { kind: 'RETRY' })).toBeNull();
    expect(problem('PROVIDER_ERROR', { kind: 'ALLOW_OVERAGE' })).not.toBeNull();
    expect(problem('AMBIGUOUS_STATE', { kind: 'RETRY' })).not.toBeNull();
    expect(problem('BROAD_EDIT', { kind: 'RETRY' })).not.toBeNull();
    expect(problem('BROAD_EDIT', { kind: 'RETRY', guidance: 'only src/a' })).toBeNull();
  });
});

it('keeps its promises for any sequence of events', async () => {
  const candidates = [...Object.values(events), readyReview, emptyPlan];
  const visited = new Set<JobState>();
  await fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 99_999 }), { minLength: 60, maxLength: 120 }),
      (choices) => {
        let current = job('QUEUED', { iteration: 0 });
        let left: JobState | null = null;
        for (const choice of choices) {
          // Mostly possible events, so that runs get far. Ending the job is left to one in 97.
          const usable = candidates.filter(
            (e) =>
              choice % 97 === 0 ||
              (transition(current, e).ok && !/CANCEL|UNRECOVERABLE|DENIED/.test(e.type)),
          );
          const next = usable[choice % usable.length];
          if (!next) continue;
          const result = transition(current, next);
          if (!result.ok) continue;

          expect(isTerminal(current.state)).toBe(false);
          if (result.to === 'READY_TO_MERGE') expect(next.type).toBe('GATE_PASSED');
          if (isSuspended(current.state) && !isSuspended(result.to) && !isTerminal(result.to)) {
            expect(result.to).toBe(left);
          }
          const { state, resumeState, reasonCode, iteration, limits } = {
            ...current,
            ...result.patch,
          };
          if (isSuspended(state) && !isSuspended(current.state)) left = resumeState;
          current = { ...current, state, resumeState, reasonCode, iteration, limits };
          visited.add(state);
          expect(resumeState !== null).toBe(isSuspended(state));
          expect(iteration).toBeLessThanOrEqual(limits['maxIterations'] ?? 0);
        }
      },
    ),
    { numRuns: 600 },
  );
  // The runs were deep enough to mean something.
  expect([...visited].sort()).toEqual([...JobState.options].sort());
});
