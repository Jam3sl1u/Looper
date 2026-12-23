import type { JobState, ReasonCode, Remedy, TransitionEvent } from '@reviewloop/contracts';

declare const gatePass: unique symbol;
/** Proof that the readiness gate held for this content. Only `evaluateGate` makes one. */
export interface GatePass {
  readonly [gatePass]: true;
  readonly tree: string;
  readonly configHash: string;
}

/** What each event must state, so that a transition can be judged without looking anything up. */
interface EventFacts {
  JOB_CLAIMED: object;
  JOB_INITIALIZED: {
    readonly pins: { sourceCommit: string; baseCommit: string; mergeBase: string };
    readonly disclosureAccepted: boolean;
  };
  AUTH_VERIFIED: object;
  WORKTREE_READY: {
    readonly branch: string;
    readonly worktreePath: string;
    /** HEAD is the pinned source commit and nothing is modified. */
    readonly atSource: boolean;
  };
  BASELINE_RECORDED: { readonly missingRequiredChecks: number };
  REVIEW_ACCEPTED: {
    /** After the engine's own checks, not what the reviewer claimed. */
    readonly verdict: 'READY_TO_MERGE' | 'CHANGES_REQUIRED';
    readonly unresolvedBlocking: number;
  };
  PLAN_ACCEPTED: { readonly targets: number; readonly undecidedFindings: number };
  CHANGES_CAPTURED: { readonly unapprovedPaths: number };
  PLAN_INFEASIBLE: { readonly earlierInIteration: number };
  CHECKS_RECORDED: { readonly missingRequiredChecks: number };
  FINAL_REVIEW_ACCEPTED: { readonly verdict: 'READY_TO_MERGE' | 'CHANGES_REQUIRED' };
  GATE_PASSED: { readonly pass: GatePass };
  REFS_MOVED: object;
  RESULT_APPLIED: object;
  RESULT_ACCEPTED: object;
  QUESTION_RAISED: { readonly questionIds: readonly string[] };
  QUESTIONS_ANSWERED: { readonly openBlockingQuestions: number };
  APPROVAL_REQUIRED: { readonly approvalId: string };
  APPROVAL_GRANTED: { readonly subjectUnchanged: boolean };
  APPROVAL_DENIED: object;
  PAUSE_REQUESTED: object;
  RESUME_REQUESTED: object;
  RATE_LIMIT_HIT: { readonly retryAt: number | null };
  RESET_REACHED: object;
  STOP_RULE_HIT: { readonly reason: ReasonCode; readonly detail: string };
  REMEDY_APPLIED: { readonly remedy: Remedy };
  REFS_RESTORED: object;
  UNRECOVERABLE_ERROR: { readonly detail: string };
  CANCEL_REQUESTED: object;
}

export type EventOf<T extends TransitionEvent> = T extends TransitionEvent
  ? { readonly type: T } & EventFacts[T]
  : never;
export type MachineEvent = EventOf<TransitionEvent>;

/** The part of a job that transitions depend on. */
export interface MachineJob {
  readonly state: JobState;
  readonly resumeState: JobState | null;
  readonly reasonCode: ReasonCode | null;
  readonly configHash: string;
  readonly iteration: number;
  readonly limits: Readonly<Record<string, number>>;
}
