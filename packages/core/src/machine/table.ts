import {
  type JobState,
  type NotificationKind,
  TERMINAL_STATES,
  type TransitionEvent,
  JobState as JobStates,
  WORK_STATES,
} from '@reviewloop/contracts';
import type { JobPatch } from '../ports/index.js';
import type { EventOf, MachineEvent, MachineJob } from './events.js';
import { remedyProblem } from './remedies.js';

/**
 * Work that follows from a transition. Running a stage is not listed: the runner derives it from
 * the stored state, so a crash cannot lose it.
 */
export type Effect =
  | { readonly kind: 'NOTIFY'; readonly notification: NotificationKind }
  /** Create the row for the iteration the job is now in. */
  | { readonly kind: 'OPEN_ITERATION' }
  /** Stop whatever still runs for the job. */
  | { readonly kind: 'STOP_RUN' };

export interface Rule {
  readonly id: string;
  readonly from: readonly JobState[];
  readonly events: readonly TransitionEvent[];
  readonly to: JobState | 'resume_state';
  /** Why the transition is not allowed, or null. */
  readonly guard: (job: MachineJob, event: MachineEvent) => string | null;
  readonly patch: (job: MachineJob, event: MachineEvent) => JobPatch;
  readonly effects: readonly Effect[];
}

const WORK: readonly JobState[] = WORK_STATES;
const terminal: readonly JobState[] = TERMINAL_STATES;
const NON_TERMINAL = JobStates.options.filter((state) => !terminal.includes(state));

function rule<E extends TransitionEvent>(
  id: string,
  from: JobState | readonly JobState[],
  events: E | readonly E[],
  to: Rule['to'],
  more: {
    guard?: (job: MachineJob, event: EventOf<E>) => string | null;
    patch?: (job: MachineJob, event: EventOf<E>) => JobPatch;
    effects?: readonly Effect[];
  } = {},
): Rule {
  return {
    id,
    from: typeof from === 'string' ? [from] : from,
    events: typeof events === 'string' ? [events] : events,
    to,
    // `transition` passes only events whose type is in `events`.
    guard: (more.guard ?? (() => null)) as Rule['guard'],
    patch: (more.patch ?? (() => ({}))) as Rule['patch'],
    effects: more.effects ?? [],
  };
}

const notify = (notification: NotificationKind): Effect => ({ kind: 'NOTIFY', notification });
const OPEN_ITERATION: Effect = { kind: 'OPEN_ITERATION' };
const STOP_RUN: Effect = { kind: 'STOP_RUN' };

const unless = (ok: boolean, problem: string): string | null => (ok ? null : problem);
const nextIteration = (job: MachineJob): JobPatch => ({ iteration: job.iteration + 1 });
const budgetLeft = (job: MachineJob): string | null =>
  unless(job.iteration < (job.limits['maxIterations'] ?? 0), 'no iteration left');
const changesRequired = (
  job: MachineJob,
  { verdict }: { readonly verdict: 'READY_TO_MERGE' | 'CHANGES_REQUIRED' },
): string | null =>
  verdict === 'CHANGES_REQUIRED' ? budgetLeft(job) : 'the verdict requires no changes';
const ready = (_job: MachineJob, event: EventOf<'REVIEW_ACCEPTED'>): string | null =>
  event.verdict === 'READY_TO_MERGE'
    ? unless(event.unresolvedBlocking === 0, 'blocking findings are unresolved')
    : 'the verdict is not ready';
const checksComplete = (
  _job: MachineJob,
  event: { readonly missingRequiredChecks: number },
): string | null =>
  unless(event.missingRequiredChecks === 0, 'a required check has no result for this content');
const remember = (job: MachineJob): JobPatch => ({
  resumeState: WORK_STATES.find((state) => state === job.state) ?? 'QUEUED',
});
const rerunGate = (): JobPatch => ({ resumeState: 'FINAL_VERIFICATION' });

/** Section 2 of the technical design. A test compares the two. */
export const TRANSITIONS: readonly Rule[] = [
  rule('T01', 'QUEUED', 'JOB_CLAIMED', 'INITIALIZING'),
  rule('T02', 'INITIALIZING', 'JOB_INITIALIZED', 'AUTHENTICATING', {
    guard: (_, e) => unless(e.disclosureAccepted, 'the data notice is not accepted'),
    patch: (_, e) => e.pins,
  }),
  rule('T03', 'AUTHENTICATING', 'AUTH_VERIFIED', 'PREPARING_WORKTREE'),
  rule('T04', 'PREPARING_WORKTREE', 'WORKTREE_READY', 'BASELINE_VALIDATION', {
    guard: (_, e) => unless(e.atSource, 'the worktree is not the pinned source'),
    patch: (_, { branch, worktreePath }) => ({ branch, worktreePath }),
  }),
  rule('T05', 'BASELINE_VALIDATION', 'BASELINE_RECORDED', 'INITIAL_REVIEW', {
    guard: checksComplete,
  }),
  rule('T06', 'INITIAL_REVIEW', 'REVIEW_ACCEPTED', 'PLANNING', {
    guard: changesRequired,
    patch: nextIteration,
    effects: [OPEN_ITERATION],
  }),
  rule('T07', 'INITIAL_REVIEW', 'REVIEW_ACCEPTED', 'FINAL_VERIFICATION', { guard: ready }),
  rule('T08', 'PLANNING', 'PLAN_ACCEPTED', 'IMPLEMENTING', {
    guard: (_, e) =>
      unless(e.targets > 0 && e.undecidedFindings === 0, 'the plan has no target or is incomplete'),
  }),
  rule('T09', 'PLANNING', 'PLAN_ACCEPTED', 'FOLLOW_UP_REVIEW', {
    guard: (_, e) =>
      unless(e.targets === 0 && e.undecidedFindings === 0, 'the plan has targets or is incomplete'),
  }),
  rule('T10', 'IMPLEMENTING', 'CHANGES_CAPTURED', 'VALIDATING', {
    guard: (_, e) => unless(e.unapprovedPaths === 0, 'a change is outside the plan'),
  }),
  rule('T11', 'VALIDATING', 'CHECKS_RECORDED', 'FOLLOW_UP_REVIEW', { guard: checksComplete }),
  rule('T12', 'FOLLOW_UP_REVIEW', 'REVIEW_ACCEPTED', 'PLANNING', {
    guard: changesRequired,
    patch: nextIteration,
    effects: [OPEN_ITERATION],
  }),
  rule('T13', 'FOLLOW_UP_REVIEW', 'REVIEW_ACCEPTED', 'FINAL_VERIFICATION', { guard: ready }),
  rule('T14', 'FINAL_VERIFICATION', 'FINAL_REVIEW_ACCEPTED', 'PLANNING', {
    guard: changesRequired,
    patch: nextIteration,
    effects: [OPEN_ITERATION],
  }),
  rule('T15', 'FINAL_VERIFICATION', 'GATE_PASSED', 'READY_TO_MERGE', {
    guard: (job, e) =>
      unless(e.pass.configHash === job.configHash, 'the gate used another configuration'),
    effects: [notify('READY')],
  }),
  rule('T16', 'FINAL_VERIFICATION', 'REFS_MOVED', 'STALE', {
    patch: rerunGate,
    effects: [notify('STALE')],
  }),
  rule('T17', 'READY_TO_MERGE', ['RESULT_APPLIED', 'RESULT_ACCEPTED'], 'COMPLETED'),
  rule('T18', 'READY_TO_MERGE', 'REFS_MOVED', 'STALE', {
    patch: rerunGate,
    effects: [notify('STALE')],
  }),
  rule('T19', WORK, 'QUESTION_RAISED', 'AWAITING_HUMAN_INPUT', {
    guard: (_, e) => unless(e.questionIds.length > 0, 'there is no question'),
    patch: remember,
    effects: [notify('QUESTION')],
  }),
  rule('T20', 'AWAITING_HUMAN_INPUT', 'QUESTIONS_ANSWERED', 'resume_state', {
    guard: (_, e) => unless(e.openBlockingQuestions === 0, 'a blocking question is open'),
  }),
  rule('T21', WORK, 'APPROVAL_REQUIRED', 'AWAITING_APPROVAL', {
    patch: remember,
    effects: [notify('APPROVAL')],
  }),
  rule('T22', 'AWAITING_APPROVAL', 'APPROVAL_GRANTED', 'resume_state', {
    guard: (_, e) => unless(e.subjectUnchanged, 'the subject changed after it was shown'),
  }),
  rule('T23', 'AWAITING_APPROVAL', 'APPROVAL_DENIED', 'BLOCKED', {
    patch: () => ({ reasonCode: 'APPROVAL_DENIED' }),
    effects: [notify('BLOCKED')],
  }),
  rule('T24', ['QUEUED', 'RATE_LIMITED', ...WORK], 'PAUSE_REQUESTED', 'PAUSED', {
    patch: (job) => (job.state === 'RATE_LIMITED' ? { retryAt: null } : remember(job)),
    effects: [STOP_RUN],
  }),
  rule('T25', 'PAUSED', 'RESUME_REQUESTED', 'resume_state'),
  rule('T26', WORK, 'RATE_LIMIT_HIT', 'RATE_LIMITED', {
    patch: (job, { retryAt }) => ({ ...remember(job), retryAt }),
    effects: [notify('RATE_LIMITED')],
  }),
  rule('T27', 'RATE_LIMITED', ['RESUME_REQUESTED', 'RESET_REACHED'], 'resume_state'),
  rule('T28', WORK, 'STOP_RULE_HIT', 'BLOCKED', {
    patch: (job, e) => ({ ...remember(job), reasonCode: e.reason, reasonDetail: e.detail }),
    effects: [notify('BLOCKED')],
  }),
  rule('T29', 'BLOCKED', 'REMEDY_APPLIED', 'resume_state', {
    guard: (job, e) => remedyProblem(job, e.remedy),
    patch: (job, { remedy }) =>
      remedy.kind === 'RAISE_LIMIT'
        ? { limits: { ...job.limits, [remedy.limit]: remedy.value } }
        : {},
  }),
  rule('T30', 'STALE', 'REFS_RESTORED', 'resume_state'),
  rule('T31', NON_TERMINAL, 'UNRECOVERABLE_ERROR', 'FAILED', {
    patch: (_, e) => ({ reasonDetail: e.detail }),
    effects: [STOP_RUN, notify('FAILED')],
  }),
  rule('T32', NON_TERMINAL, 'CANCEL_REQUESTED', 'CANCELLED', { effects: [STOP_RUN] }),
  rule('T33', 'IMPLEMENTING', 'PLAN_INFEASIBLE', 'PLANNING', {
    guard: (_, e) =>
      unless(e.earlierInIteration === 0, 'the planner already had a second try in this iteration'),
  }),
];
