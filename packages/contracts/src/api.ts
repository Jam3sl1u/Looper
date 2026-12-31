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
  /** Defaults to the main branch. */
  base: z.string().min(1).optional(),
  profile: z.string().min(1).optional(),
  maxIterations: z.int().positive().max(9999).optional(),
  supersedes: z.string().optional(),
  /** Keys of notices that the user agreed to. The answer NOT_ACCEPTED names the next one. */
  accept: z.array(z.string()).max(100).optional(),
  /** Keys of proposed commands that the user does not want. */
  decline: z.array(z.string()).max(100).optional(),
});
export type StartJobRequest = z.infer<typeof StartJobRequest>;

/** Something the user has to agree to once for each repository. */
export const Notice = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('DATA'), key: z.string(), repositoryPath: z.string() }),
  z.strictObject({ kind: z.literal('NO_CHECKS'), key: z.string(), repositoryPath: z.string() }),
  /** A command that the repository proposes. The key is a hash of exactly this command. */
  z.strictObject({
    kind: z.literal('COMMAND'),
    key: z.string(),
    repositoryPath: z.string(),
    name: z.string(),
    purpose: z.enum(['setup', 'check']),
    argv: z.array(z.string()),
  }),
]);
export type Notice = z.infer<typeof Notice>;

export const StartJobResponse = z.strictObject({
  jobId: idSchema('job'),
  sourceRef: z.string(),
  baseRef: z.string(),
  repositoryPath: z.string(),
  /** Where settings for this repository belong. */
  repositoryConfigPath: z.string(),
  /** Changed files in the checkout. They are not reviewed. */
  uncommittedFiles: z.int().nonnegative(),
  secretFiles: z.array(z.string()),
  /** Commands that the repository proposes and the user did not approve. They do not run. */
  proposals: z.array(
    z.strictObject({
      kind: z.enum(['setup', 'check']),
      name: z.string(),
      argv: z.array(z.string()),
    }),
  ),
  ignoredSettings: z.array(z.string()),
});
export type StartJobResponse = z.infer<typeof StartJobResponse>;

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
  /** A branch, by its full name. */
  targetRef: z.string().min(1),
  /** Where the user saw it. Without it, where it is now. */
  expectedTargetCommit: GitObjectId.optional(),
  confirm: z.literal(true),
});
export type ApplyRequest = z.infer<typeof ApplyRequest>;

export const ApplyResponse = z.strictObject({ commit: GitObjectId });
export type ApplyResponse = z.infer<typeof ApplyResponse>;

export const DiscardRequest = z.strictObject({
  /** `keep unless merged` keeps a branch whose commits are nowhere else. */
  branch: z.enum(['delete', 'keep unless merged']),
  confirm: z.literal(true),
});
export type DiscardRequest = z.infer<typeof DiscardRequest>;

/** Response of every list endpoint. */
export function page<T extends z.ZodType>(item: T) {
  return z.strictObject({ items: z.array(item), nextCursor: z.string().nullable() });
}
