import { z } from 'zod';

/** States in which the engine is doing something. Order follows the normal path. */
export const WORK_STATES = [
  'INITIALIZING',
  'AUTHENTICATING',
  'PREPARING_WORKTREE',
  'BASELINE_VALIDATION',
  'INITIAL_REVIEW',
  'PLANNING',
  'IMPLEMENTING',
  'VALIDATING',
  'FOLLOW_UP_REVIEW',
  'FINAL_VERIFICATION',
] as const;
/** Waiting states that always remember where to resume. */
export const SUSPENDED_STATES = [
  'AWAITING_HUMAN_INPUT',
  'AWAITING_APPROVAL',
  'PAUSED',
  'RATE_LIMITED',
  'STALE',
  'BLOCKED',
] as const;
export const WAITING_STATES = ['QUEUED', ...SUSPENDED_STATES, 'READY_TO_MERGE'] as const;
export const TERMINAL_STATES = ['COMPLETED', 'FAILED', 'CANCELLED'] as const;

export const JobState = z.enum([...WORK_STATES, ...WAITING_STATES, ...TERMINAL_STATES]);
export type JobState = z.infer<typeof JobState>;

/** Where a suspended job may continue: any work state, or the queue. */
export const ResumeState = z.enum(['QUEUED', ...WORK_STATES]);
export type ResumeState = z.infer<typeof ResumeState>;

/** A stage attempt always belongs to one work state. */
export const Stage = z.enum(WORK_STATES);
export type Stage = z.infer<typeof Stage>;

export const AttemptStatus = z.enum([
  'PREPARED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'INTERRUPTED',
]);
export type AttemptStatus = z.infer<typeof AttemptStatus>;

/** Most severe first. */
export const Severity = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);
export type Severity = z.infer<typeof Severity>;

/** Negative when `a` is less severe than `b`, positive when more severe. */
export function compareSeverity(a: Severity, b: Severity): number {
  return Severity.options.indexOf(b) - Severity.options.indexOf(a);
}

export const Category = z.enum([
  'CORRECTNESS',
  'SECURITY',
  'DATA_INTEGRITY',
  'CONCURRENCY',
  'PERFORMANCE',
  'RESOURCE_LIFETIME',
  'API_COMPATIBILITY',
  'ARCHITECTURE',
  'ERROR_HANDLING',
  'TESTING',
  'VALIDATION',
  'OTHER',
]);
export type Category = z.infer<typeof Category>;

export const Verdict = z.enum(['READY_TO_MERGE', 'CHANGES_REQUIRED', 'NEEDS_INPUT', 'BLOCKED']);
export type Verdict = z.infer<typeof Verdict>;

export const ReviewKind = z.enum(['INITIAL', 'FOLLOW_UP', 'FINAL']);
export type ReviewKind = z.infer<typeof ReviewKind>;

export const Disposition = z.enum([
  'VALID',
  'FALSE_POSITIVE',
  'DUPLICATE',
  'INTENTIONAL',
  'NON_BLOCKING',
  'NEEDS_CLARIFICATION',
]);
export type Disposition = z.infer<typeof Disposition>;

export const FindingStatus = z.enum([
  'OPEN',
  'VALIDATED',
  'IN_PROGRESS',
  'RESOLVED',
  'VERIFIED',
  'REJECTED',
  'DEFERRED',
  'REOPENED',
  'NEEDS_INPUT',
]);
export type FindingStatus = z.infer<typeof FindingStatus>;

export const FindingRelation = z.enum(['POSSIBLE_DUPLICATE', 'DUPLICATE']);
export type FindingRelation = z.infer<typeof FindingRelation>;

export const CheckpointValidation = z.enum(['PENDING', 'PASSED', 'FAILED']);
export type CheckpointValidation = z.infer<typeof CheckpointValidation>;

export const ValidationRunKind = z.enum(['SETUP', 'BASELINE', 'ITERATION']);
export type ValidationRunKind = z.infer<typeof ValidationRunKind>;

export const CheckOutcome = z.enum(['PASSED', 'FAILED', 'TIMED_OUT', 'ERROR', 'SKIPPED']);
export type CheckOutcome = z.infer<typeof CheckOutcome>;

export const QuestionStatus = z.enum(['OPEN', 'ANSWERED', 'WITHDRAWN']);
export type QuestionStatus = z.infer<typeof QuestionStatus>;

export const ApprovalKind = z.enum([
  'COMMAND',
  'SCOPE',
  'WAIVER',
  'NETWORK',
  'WEAKER_SANDBOX',
  'PAID_OVERAGE',
]);
export type ApprovalKind = z.infer<typeof ApprovalKind>;

export const ApprovalStatus = z.enum(['PENDING', 'GRANTED', 'DENIED', 'REVOKED']);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const ApplyStatus = z.enum(['STARTED', 'SUCCEEDED', 'CONFLICT', 'FAILED']);
export type ApplyStatus = z.infer<typeof ApplyStatus>;

export const OutboxStatus = z.enum(['PENDING', 'SENDING', 'SENT', 'FAILED']);
export type OutboxStatus = z.infer<typeof OutboxStatus>;

export const NotificationKind = z.enum([
  'QUESTION',
  'APPROVAL',
  'RATE_LIMITED',
  'BLOCKED',
  'FAILED',
  'READY',
  'STALE',
]);
export type NotificationKind = z.infer<typeof NotificationKind>;

/** Roles in the workflow, each with its own provider, model and prompt. */
export const AgentRole = z.enum([
  'initialReview',
  'planning',
  'implementation',
  'followUp',
  'finalVerification',
]);
export type AgentRole = z.infer<typeof AgentRole>;

export const ProviderId = z.enum(['codex', 'claude', 'fake']);
export type ProviderId = z.infer<typeof ProviderId>;

export const Effort = z.enum(['low', 'medium', 'high']);
export type Effort = z.infer<typeof Effort>;

export const BillingMode = z.enum(['subscription', 'apiKey']);
export type BillingMode = z.infer<typeof BillingMode>;

/** Which client a user decision came through. */
export const ClientKind = z.enum(['cli', 'vscode', 'jetbrains', 'dashboard']);
export type ClientKind = z.infer<typeof ClientKind>;
