import {
  AttemptStatus,
  BillingMode,
  Effort,
  GitObjectId,
  idSchema,
  JobState,
  NotificationKind,
  OutboxStatus,
  ProviderId,
  ReasonCode,
  ResumeState,
  Sha256,
  Stage,
  Timestamp,
} from '@reviewloop/contracts';
import { z } from 'zod';

// One schema per table. Storage checks every row it reads against these.

export const AttemptRecord = z.strictObject({
  id: idSchema('attempt'),
  jobId: idSchema('job'),
  iterationId: idSchema('iteration').nullable(),
  stage: Stage,
  /** Counts from 1 for each job and stage. */
  ordinal: z.int().positive(),
  status: AttemptStatus,
  inputTree: GitObjectId.nullable(),
  inputSha256: Sha256.nullable(),
  configHash: Sha256,
  promptVersionId: idSchema('promptVersion').nullable(),
  provider: ProviderId.nullable(),
  requestedModel: z.string().nullable(),
  /** Null when the provider does not report it. */
  servedModel: z.string().nullable(),
  effort: Effort.nullable(),
  authMode: BillingMode.nullable(),
  pid: z.int().positive().nullable(),
  /** Together with `pid`, tells our process from a later one that got the same number. */
  processStartedAt: z.string().nullable(),
  errorCode: z.string().nullable(),
  errorDetail: z.string().nullable(),
  createdAt: Timestamp,
  startedAt: Timestamp.nullable(),
  finishedAt: Timestamp.nullable(),
});
export type AttemptRecord = z.infer<typeof AttemptRecord>;

export const IterationRecord = z.strictObject({
  id: idSchema('iteration'),
  jobId: idSchema('job'),
  number: z.int().positive(),
  startTree: GitObjectId,
  endTree: GitObjectId.nullable(),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type IterationRecord = z.infer<typeof IterationRecord>;

export const JobRecord = z.strictObject({
  id: idSchema('job'),
  repositoryId: idSchema('repository'),
  configHash: Sha256,
  state: JobState,
  resumeState: ResumeState.nullable(),
  resumeAttemptId: idSchema('attempt').nullable(),
  reasonCode: ReasonCode.nullable(),
  reasonDetail: z.string().nullable(),
  retryAt: Timestamp.nullable(),
  sourceRef: z.string(),
  baseRef: z.string(),
  sourceCommit: GitObjectId.nullable(),
  baseCommit: GitObjectId.nullable(),
  mergeBase: GitObjectId.nullable(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  iteration: z.int().nonnegative(),
  finalReviewCount: z.int().nonnegative(),
  /** Limits of this job. They start from its configuration and may be raised by the user. */
  limits: z.record(z.string(), z.number()),
  supersedesJobId: idSchema('job').nullable(),
  version: z.int().positive(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type JobRecord = z.infer<typeof JobRecord>;

export const OutboxRecord = z.strictObject({
  id: idSchema('notification'),
  dedupeKey: z.string(),
  jobId: idSchema('job'),
  kind: NotificationKind,
  payload: z.record(z.string(), z.unknown()),
  status: OutboxStatus,
  tries: z.int().nonnegative(),
  nextTryAt: Timestamp,
  sentAt: Timestamp.nullable(),
});
export type OutboxRecord = z.infer<typeof OutboxRecord>;

export const RepositoryRecord = z.strictObject({
  id: idSchema('repository'),
  /** Canonical path of the working tree root. */
  rootPath: z.string(),
  gitCommonDir: z.string(),
  /** When the user accepted that code is sent to the providers. */
  disclosureAcceptedAt: Timestamp.nullable(),
  /** When the user accepted reviews without any configured check. */
  noChecksAcceptedAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type RepositoryRecord = z.infer<typeof RepositoryRecord>;
