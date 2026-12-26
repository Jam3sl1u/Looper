import { z } from 'zod';
import { idSchema, Timestamp } from './ids.js';
import { SchemaVersion } from './version.js';

/** Events that can move a job to another state: the triggers of transitions T01 to T33. */
export const TransitionEvent = z.enum([
  'JOB_CLAIMED',
  'JOB_INITIALIZED',
  'AUTH_VERIFIED',
  'WORKTREE_READY',
  'BASELINE_RECORDED',
  'REVIEW_ACCEPTED',
  'PLAN_ACCEPTED',
  'CHANGES_CAPTURED',
  'PLAN_INFEASIBLE',
  'CHECKS_RECORDED',
  'FINAL_REVIEW_ACCEPTED',
  'GATE_PASSED',
  'REFS_MOVED',
  'RESULT_APPLIED',
  'RESULT_ACCEPTED',
  'QUESTION_RAISED',
  'QUESTIONS_ANSWERED',
  'APPROVAL_REQUIRED',
  'APPROVAL_GRANTED',
  'APPROVAL_DENIED',
  'PAUSE_REQUESTED',
  'RESUME_REQUESTED',
  'RATE_LIMIT_HIT',
  'RESET_REACHED',
  'STOP_RULE_HIT',
  'REMEDY_APPLIED',
  'REFS_RESTORED',
  'UNRECOVERABLE_ERROR',
  'CANCEL_REQUESTED',
]);
export type TransitionEvent = z.infer<typeof TransitionEvent>;

export const EventEnvelope = z.strictObject({
  schemaVersion: SchemaVersion,
  /** Increases across all jobs. Used to resume a stream. */
  seq: z.int().positive(),
  jobId: idSchema('job'),
  /** Counts from 1 within a job, without gaps. */
  jobSeq: z.int().positive(),
  /** Not an enum, so that an older client can skip a type it does not know. */
  type: z.string().min(1),
  attemptId: idSchema('attempt').nullable(),
  at: Timestamp,
  payload: z.record(z.string(), z.unknown()),
});
export type EventEnvelope = z.infer<typeof EventEnvelope>;
