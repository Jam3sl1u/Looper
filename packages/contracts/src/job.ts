import { z } from 'zod';
import { JobState, ResumeState } from './enums.js';
import { ReasonCode } from './errors.js';
import { GitObjectId, idSchema, Timestamp } from './ids.js';
import { SchemaVersion } from './version.js';

export const JobSummary = z.strictObject({
  schemaVersion: SchemaVersion,
  id: idSchema('job'),
  repositoryId: idSchema('repository'),
  repositoryPath: z.string(),
  profile: z.string(),
  state: JobState,
  resumeState: ResumeState.nullable(),
  reasonCode: ReasonCode.nullable(),
  reasonDetail: z.string().nullable(),
  /** When a rate-limited job tries again, if the provider said. */
  retryAt: Timestamp.nullable(),
  sourceRef: z.string(),
  baseRef: z.string(),
  sourceCommit: GitObjectId.nullable(),
  baseCommit: GitObjectId.nullable(),
  branch: z.string().nullable(),
  iteration: z.int().nonnegative(),
  maxIterations: z.int().positive(),
  openFindings: z.int().nonnegative(),
  openQuestions: z.int().nonnegative(),
  pendingApprovals: z.int().nonnegative(),
  supersedesJobId: idSchema('job').nullable(),
  /** For `If-Match`: rejects a change based on an outdated view. */
  version: z.int().positive(),
  /** Connect to the event stream with this to continue without a gap. */
  lastSeq: z.int().nonnegative(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type JobSummary = z.infer<typeof JobSummary>;
