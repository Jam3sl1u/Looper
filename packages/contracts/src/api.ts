import { z } from 'zod';
import { AgentRole, Effort } from './enums.js';
import { GitObjectId, idSchema, Sha256 } from './ids.js';

/** Absolute POSIX path. The daemon still canonicalizes it and checks that the user owns it. */
export const AbsolutePath = z
  .string()
  .max(4096)
  .regex(/^\/[^\0]*$/, 'must be an absolute path');

export const StartJobRequest = z.strictObject({
  repoPath: AbsolutePath,
  /** Defaults to the current branch. */
  source: z.string().min(1).optional(),
  base: z.string().min(1),
  profile: z.string().min(1).optional(),
  /** Checked against the configuration schema for flags by the daemon. */
  overrides: z.record(z.string(), z.unknown()).optional(),
  supersedes: idSchema('job').optional(),
});
export type StartJobRequest = z.infer<typeof StartJobRequest>;

/** What the user decided about a blocked job. Which remedy fits which reason is an engine rule. */
export const Remedy = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('RETRY'),
    guidance: z.string().min(1).max(10_000).optional(),
  }),
  z.strictObject({
    kind: z.literal('RAISE_LIMIT'),
    limit: z.enum([
      'maxIterations',
      'maxRepeatedFindingAttempts',
      'maxFinalReviews',
      'jobActiveTime',
    ]),
    value: z.int().positive(),
  }),
  z.strictObject({
    kind: z.literal('CHANGE_MODEL'),
    role: AgentRole,
    model: z.string().min(1),
    effort: Effort,
  }),
  z.strictObject({ kind: z.literal('ALLOW_OVERAGE') }),
  z.strictObject({ kind: z.literal('KEEP_PARTIAL_WORK') }),
  z.strictObject({ kind: z.literal('DISCARD_PARTIAL_WORK') }),
]);
export type Remedy = z.infer<typeof Remedy>;

export const ResumeRequest = z.strictObject({ remedy: Remedy.optional() });
export type ResumeRequest = z.infer<typeof ResumeRequest>;

export const AnswerRequest = z
  .strictObject({
    choiceId: z.string().min(1).optional(),
    text: z.string().min(1).max(10_000).optional(),
  })
  .refine((a) => a.choiceId !== undefined || a.text !== undefined, 'needs a choice or a text');
export type AnswerRequest = z.infer<typeof AnswerRequest>;

export const ApprovalDecisionRequest = z.strictObject({
  decision: z.enum(['GRANT', 'DENY']),
  /** The subject the user actually saw. A changed subject needs a new decision. */
  subjectHash: Sha256,
  reason: z.string().max(2000).optional(),
});
export type ApprovalDecisionRequest = z.infer<typeof ApprovalDecisionRequest>;

export const ApplyRequest = z.strictObject({
  mode: z.enum(['fast-forward', 'cherry-pick']),
  targetRef: z.string().min(1),
  expectedTargetCommit: GitObjectId,
  confirm: z.literal(true),
});
export type ApplyRequest = z.infer<typeof ApplyRequest>;

/** Response of every list endpoint. */
export function page<T extends z.ZodType>(item: T) {
  return z.strictObject({ items: z.array(item), nextCursor: z.string().nullable() });
}
