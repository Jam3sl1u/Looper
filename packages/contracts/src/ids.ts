import { z } from 'zod';

/** IDs are ULIDs with a type prefix, so a job ID can never pass for an attempt ID. */
export const ID_PREFIXES = {
  repository: 'repo',
  job: 'job',
  iteration: 'itr',
  attempt: 'att',
  session: 'ses',
  usage: 'use',
  review: 'rev',
  finding: 'fnd',
  findingHistory: 'fnh',
  plan: 'pln',
  report: 'rpt',
  checkpoint: 'chk',
  validationRun: 'run',
  checkResult: 'res',
  waiver: 'wvr',
  question: 'qst',
  answer: 'ans',
  approval: 'apr',
  applyOperation: 'apl',
  promptVersion: 'pmt',
  notification: 'ntf',
} as const;
export type IdKind = keyof typeof ID_PREFIXES;
export type Id<K extends IdKind> = `${(typeof ID_PREFIXES)[K]}_${string}`;

// Crockford base32. The first character is at most 7, because a ULID holds 128 bits.
const ULID = '[0-7][0-9A-HJKMNP-TV-Z]{25}';

export function idSchema<K extends IdKind>(kind: K): z.ZodType<Id<K>, string> {
  const pattern = new RegExp(`^${ID_PREFIXES[kind]}_${ULID}$`);
  return z.string().regex(pattern, `must be a ${kind} ID`) as unknown as z.ZodType<Id<K>, string>;
}

/** Git object name: SHA-1, or SHA-256 in repositories that use it. */
export const GitObjectId = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'must be a full Git object name');
export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'must be a SHA-256 hash');
/** Unix milliseconds. */
export const Timestamp = z.int().nonnegative();
