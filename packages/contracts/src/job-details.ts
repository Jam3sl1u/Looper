import { z } from 'zod';
import { AgentQuestion } from './questions.js';
import {
  ApprovalKind,
  AttemptStatus,
  CheckOutcome,
  FindingStatus,
  QuestionStatus,
  Severity,
  Stage,
} from './enums.js';
import { GitObjectId, idSchema, Sha256, Timestamp } from './ids.js';
import { JobSummary } from './job.js';

export const JobFinding = z.strictObject({
  /** `F1`, `F2`: how agents and people call it. */
  id: z.string(),
  status: FindingStatus,
  severity: Severity,
  blocking: z.boolean(),
  title: z.string(),
  description: z.string(),
  evidence: z.string(),
  recommendation: z.string(),
  file: z.string().nullable(),
  /** In the content that was reviewed last. */
  line: z.int().nullable(),
});
export type JobFinding = z.infer<typeof JobFinding>;

export const JobCheck = z.strictObject({
  name: z.string(),
  required: z.boolean(),
  outcome: CheckOutcome,
  /** It failed in the same way before the review. */
  preExisting: z.boolean(),
  /** For a failure: its output did not name tests, so a new failure could look like the old one. */
  comparison: z.enum(['precise', 'coarse']).nullable(),
  /** Output, for `/logs/:sha256`. */
  logSha256: Sha256.nullable(),
});
export type JobCheck = z.infer<typeof JobCheck>;

export const JobApproval = z.strictObject({
  id: idSchema('approval'),
  kind: ApprovalKind,
  /** What exactly, and the hash that a decision must repeat. */
  subject: z.record(z.string(), z.unknown()),
  subjectHash: Sha256,
});
export type JobApproval = z.infer<typeof JobApproval>;

export const JobQuestion = AgentQuestion.extend({
  id: idSchema('question'),
  status: QuestionStatus,
  answer: z
    .strictObject({ choiceId: z.string().nullable(), text: z.string().nullable() })
    .nullable(),
});
export type JobQuestion = z.infer<typeof JobQuestion>;

/** A way to go on with a blocked job. */
export const RemedyOption = z.strictObject({
  kind: z.enum(['RETRY', 'RAISE_LIMIT', 'ALLOW_OVERAGE', 'DISCARD_PARTIAL_WORK']),
  needsGuidance: z.boolean(),
  /** For RAISE_LIMIT: which one, and the value that must be exceeded. */
  limit: z
    .strictObject({
      name: z.enum([
        'maxIterations',
        'maxRepeatedFindingAttempts',
        'maxFinalReviews',
        'jobActiveTime',
      ]),
      value: z.int(),
    })
    .nullable(),
});
export type RemedyOption = z.infer<typeof RemedyOption>;

/** Everything a user wants to know about a job. */
export const JobDetails = JobSummary.extend({
  worktreePath: z.string().nullable(),
  /** The newest commit of ReviewLoop, if something was changed. */
  resultCommit: GitObjectId.nullable(),
  findings: z.array(JobFinding),
  /** Results on the newest content that was checked. */
  checks: z.array(JobCheck),
  /** What the user has to allow before the job goes on. */
  approvals: z.array(JobApproval),
  questions: z.array(JobQuestion),
  /** What helps, if the job is blocked. */
  remedies: z.array(RemedyOption),
});
export type JobDetails = z.infer<typeof JobDetails>;

export const JobAttempt = z.strictObject({
  id: idSchema('attempt'),
  stage: Stage,
  status: AttemptStatus,
  iteration: z.int().nullable(),
  model: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  /** Text for `/logs/:sha256`, redacted. */
  logs: z.array(z.strictObject({ name: z.string(), sha256: Sha256 })),
});
export type JobAttempt = z.infer<typeof JobAttempt>;

export const JobHistory = z.strictObject({ attempts: z.array(JobAttempt) });
export type JobHistory = z.infer<typeof JobHistory>;

export const ChangedFiles = z.strictObject({
  from: GitObjectId,
  to: GitObjectId,
  items: z.array(
    z.strictObject({
      path: z.string(),
      kind: z.enum(['added', 'modified', 'deleted']),
      lines: z.int().nullable(),
    }),
  ),
});
export type ChangedFiles = z.infer<typeof ChangedFiles>;
