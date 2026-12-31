import {
  ApplyStatus,
  AgentQuestion,
  Answer,
  ApprovalKind,
  ApprovalStatus,
  AttemptStatus,
  BillingMode,
  Category,
  CheckpointValidation,
  CheckResult,
  Disposition,
  Effort,
  FindingRelation,
  FindingStatus,
  GitObjectId,
  idSchema,
  ImplementationReport,
  JobState,
  NotificationKind,
  OutboxStatus,
  ProviderId,
  QuestionStatus,
  ReasonCode,
  RemediationPlan,
  ResumeState,
  ReviewKind,
  ReviewResult,
  Severity,
  Sha256,
  Stage,
  Timestamp,
  UsageRecord,
  ValidationRunKind,
  Verdict,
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
  /** What the agent said and did, redacted. */
  transcriptSha256: Sha256.nullable(),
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

/** Who changed a finding. */
export const FindingActor = z.enum(['reviewer', 'planner', 'implementer', 'engine', 'user']);
export type FindingActor = z.infer<typeof FindingActor>;

export const FindingBody = z.strictObject({
  /** A failed check has no reviewer, and no agent may argue about it. */
  origin: z.enum(['review', 'check']),
  /** Set when `origin` is `check`. */
  checkName: z.string().nullable(),
  /** The reviewer's own label, kept as a note. */
  reporterId: z.string().nullable(),
  description: z.string(),
  evidence: z.string(),
  recommendation: z.string(),
  confidence: z.number().nullable(),
});
export type FindingBody = z.infer<typeof FindingBody>;

export const FindingRecord = z.strictObject({
  id: idSchema('finding'),
  jobId: idSchema('job'),
  /** Counts from 1 within a job. Agents and people see it as `F1`. */
  number: z.int().positive(),
  status: FindingStatus,
  severity: Severity,
  category: Category,
  blocking: z.boolean(),
  file: z.string().nullable(),
  symbol: z.string().nullable(),
  startLine: z.int().positive().nullable(),
  endLine: z.int().positive().nullable(),
  title: z.string(),
  body: FindingBody,
  fingerprint: Sha256,
  /** Fix attempts that ended, successful or not. */
  attemptCount: z.int().nonnegative(),
  /** How often a reviewer maintained it against the planner. */
  disputeCount: z.int().nonnegative(),
  firstReviewId: idSchema('review').nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type FindingRecord = z.infer<typeof FindingRecord>;

export const FindingHistoryRecord = z.strictObject({
  id: idSchema('findingHistory'),
  findingId: idSchema('finding'),
  attemptId: idSchema('attempt').nullable(),
  actor: FindingActor,
  fromStatus: FindingStatus.nullable(),
  /** Equal to `fromStatus` for a note that changes nothing, such as a dispute. */
  toStatus: FindingStatus,
  disposition: Disposition.nullable(),
  rationale: z.string().nullable(),
  evidence: z.string().nullable(),
  checkpointId: idSchema('checkpoint').nullable(),
  createdAt: Timestamp,
});
export type FindingHistoryRecord = z.infer<typeof FindingHistoryRecord>;

export const FindingLinkRecord = z.strictObject({
  findingId: idSchema('finding'),
  otherId: idSchema('finding'),
  relation: FindingRelation,
  score: z.number().nullable(),
});
export type FindingLinkRecord = z.infer<typeof FindingLinkRecord>;

export const PromptVersionRecord = z.strictObject({
  id: idSchema('promptVersion'),
  /** The role the prompt is for, or `constraints`. */
  name: z.string().min(1),
  /** The file it came from. */
  source: z.string(),
  contentSha256: Sha256,
  content: z.string(),
  createdAt: Timestamp,
});
export type PromptVersionRecord = z.infer<typeof PromptVersionRecord>;

export const SessionRecord = z.strictObject({
  id: idSchema('session'),
  attemptId: idSchema('attempt'),
  provider: ProviderId,
  /** The provider's own ID. */
  externalId: z.string().min(1),
  createdAt: Timestamp,
});
export type SessionRecord = z.infer<typeof SessionRecord>;

export const StoredUsage = UsageRecord.extend({
  id: idSchema('usage'),
  attemptId: idSchema('attempt'),
});
export type StoredUsage = z.infer<typeof StoredUsage>;

export const ReviewRecord = z.strictObject({
  id: idSchema('review'),
  attemptId: idSchema('attempt'),
  jobId: idSchema('job'),
  kind: ReviewKind,
  /** The content that was reviewed. */
  tree: GitObjectId,
  configHash: Sha256,
  reportedVerdict: Verdict,
  /** What the engine acts on. */
  effectiveVerdict: Verdict,
  report: ReviewResult,
  createdAt: Timestamp,
});
export type ReviewRecord = z.infer<typeof ReviewRecord>;

export const PlanRecord = z.strictObject({
  id: idSchema('plan'),
  attemptId: idSchema('attempt'),
  iterationId: idSchema('iteration'),
  plan: RemediationPlan,
  createdAt: Timestamp,
});
export type PlanRecord = z.infer<typeof PlanRecord>;

export const ImplementationRecord = z.strictObject({
  id: idSchema('report'),
  attemptId: idSchema('attempt'),
  planId: idSchema('plan'),
  report: ImplementationReport,
  /** What really changed, whatever the report says. */
  actualPaths: z.array(z.string()),
  createdAt: Timestamp,
});
export type ImplementationRecord = z.infer<typeof ImplementationRecord>;

export const CheckpointRecord = z.strictObject({
  id: idSchema('checkpoint'),
  jobId: idSchema('job'),
  attemptId: idSchema('attempt'),
  commitSha: GitObjectId,
  parentSha: GitObjectId,
  tree: GitObjectId,
  validation: CheckpointValidation,
  createdAt: Timestamp,
});
export type CheckpointRecord = z.infer<typeof CheckpointRecord>;

export const ValidationRunRecord = z.strictObject({
  id: idSchema('validationRun'),
  attemptId: idSchema('attempt'),
  kind: ValidationRunKind,
  tree: GitObjectId,
  configHash: Sha256,
  sandbox: z.string(),
  startedAt: Timestamp,
  /** Null while it runs, and for a run that was interrupted. */
  finishedAt: Timestamp.nullable(),
  results: z.array(CheckResult),
});
export type ValidationRunRecord = z.infer<typeof ValidationRunRecord>;

export const QuestionRecord = z.strictObject({
  id: idSchema('question'),
  jobId: idSchema('job'),
  attemptId: idSchema('attempt').nullable(),
  findingId: idSchema('finding').nullable(),
  topicKey: z.string(),
  blocking: z.boolean(),
  status: QuestionStatus,
  question: AgentQuestion,
  createdAt: Timestamp,
  answer: Answer.nullable(),
});
export type QuestionRecord = z.infer<typeof QuestionRecord>;

/** A change to a branch of the user. Stored before Git is called, so that a crash can be sorted out. */
export const ApplyOperationRecord = z.strictObject({
  id: idSchema('applyOperation'),
  jobId: idSchema('job'),
  mode: z.enum(['fast-forward', 'cherry-pick']),
  targetRef: z.string(),
  expectedBefore: GitObjectId,
  expectedAfter: GitObjectId.nullable(),
  status: ApplyStatus,
  createdAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type ApplyOperationRecord = z.infer<typeof ApplyOperationRecord>;

export const ApprovalRecord = z.strictObject({
  id: idSchema('approval'),
  jobId: idSchema('job').nullable(),
  repositoryId: idSchema('repository'),
  kind: ApprovalKind,
  subjectHash: Sha256,
  /** What the user is asked to allow. */
  subject: z.record(z.string(), z.unknown()),
  status: ApprovalStatus,
  actor: z.string().nullable(),
  createdAt: Timestamp,
  decidedAt: Timestamp.nullable(),
});
export type ApprovalRecord = z.infer<typeof ApprovalRecord>;
