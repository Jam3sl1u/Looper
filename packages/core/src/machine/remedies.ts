import type { ReasonCode, Remedy } from '@reviewloop/contracts';
import type { MachineJob } from './events.js';

type Limit = Extract<Remedy, { kind: 'RAISE_LIMIT' }>['limit'];
type RemedyKind = Exclude<Remedy['kind'], 'RAISE_LIMIT'>;
type Rule =
  | { readonly raise: Limit }
  | { readonly kinds: readonly RemedyKind[]; readonly needsGuidance?: true };

const RETRY: Rule = { kinds: ['RETRY'] };
/** Trying again checks the model again. It never picks another one. */
const MODEL: Rule = { kinds: ['CHANGE_MODEL', 'RETRY'] };

/** Cancelling is always possible and not listed. */
export const REMEDIES: Readonly<Record<ReasonCode, Rule>> = {
  MAX_ITERATIONS: { raise: 'maxIterations' },
  REPEATED_FINDING: { raise: 'maxRepeatedFindingAttempts' },
  FINAL_REVIEW_LIMIT: { raise: 'maxFinalReviews' },
  JOB_TIME_LIMIT: { raise: 'jobActiveTime' },
  OSCILLATION: { kinds: ['RETRY'], needsGuidance: true },
  BROAD_EDIT: { kinds: ['RETRY'], needsGuidance: true },
  AUTH_MODE_MISMATCH: RETRY,
  NOT_AUTHENTICATED: RETRY,
  AUTH_AMBIGUOUS: RETRY,
  PAID_OVERAGE_DETECTED: { kinds: ['ALLOW_OVERAGE', 'RETRY'] },
  MODEL_UNAVAILABLE: MODEL,
  EFFORT_UNSUPPORTED: MODEL,
  MODEL_SUBSTITUTED: MODEL,
  CAPABILITY_MISSING: RETRY,
  SANDBOX_UNAVAILABLE: RETRY,
  INVALID_AGENT_OUTPUT: RETRY,
  PROVIDER_REFUSED: RETRY,
  PROVIDER_ERROR: RETRY,
  SETUP_FAILED: RETRY,
  CHECKS_NOT_CONFIGURED: RETRY,
  CHECK_INFRASTRUCTURE: RETRY,
  POLICY_VIOLATION: RETRY,
  APPROVAL_DENIED: RETRY,
  AMBIGUOUS_STATE: { kinds: ['KEEP_PARTIAL_WORK', 'DISCARD_PARTIAL_WORK'] },
};

/** Why the remedy does not address the reason the job is blocked for, or null if it does. */
export function remedyProblem(
  { reasonCode, limits }: Pick<MachineJob, 'reasonCode' | 'limits'>,
  remedy: Remedy,
): string | null {
  if (reasonCode === null) return 'the job has no block reason';
  const rule = REMEDIES[reasonCode];
  if ('raise' in rule) {
    if (remedy.kind !== 'RAISE_LIMIT' || remedy.limit !== rule.raise) {
      return `${reasonCode} needs a higher ${rule.raise}`;
    }
    return remedy.value > (limits[rule.raise] ?? 0)
      ? null
      : `${rule.raise} must become higher than ${limits[rule.raise] ?? 0}`;
  }
  if (remedy.kind === 'RAISE_LIMIT' || !rule.kinds.includes(remedy.kind)) {
    return `${reasonCode} needs ${rule.kinds.join(' or ')}`;
  }
  if (rule.needsGuidance && remedy.kind === 'RETRY' && remedy.guidance === undefined) {
    return `${reasonCode} needs guidance for the next try`;
  }
  return null;
}
