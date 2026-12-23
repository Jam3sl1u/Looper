import { z } from 'zod';
import { CheckOutcome } from './enums.js';
import { idSchema, Sha256, Timestamp } from './ids.js';

export const CheckResult = z.strictObject({
  id: idSchema('checkResult'),
  runId: idSchema('validationRun'),
  checkName: z.string().min(1),
  required: z.boolean(),
  argv: z.array(z.string()).min(1),
  outcome: CheckOutcome,
  exitCode: z.int().nullable(),
  durationMs: z.int().nonnegative(),
  failureSignature: z.string().nullable(),
  /** The same failure was recorded on the unmodified source. */
  preExisting: z.boolean(),
  mutatedFiles: z.boolean(),
  logSha256: Sha256.nullable(),
});
export type CheckResult = z.infer<typeof CheckResult>;

/** A user's decision to accept one failure of one check in one job. */
export const Waiver = z.strictObject({
  id: idSchema('waiver'),
  jobId: idSchema('job'),
  checkName: z.string().min(1),
  failureSignature: z.string().min(1),
  reason: z.string().min(1).max(2000),
  actor: z.string().min(1),
  createdAt: Timestamp,
});
export type Waiver = z.infer<typeof Waiver>;
