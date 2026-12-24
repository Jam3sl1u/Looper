import type { ReasonCode } from '@reviewloop/contracts';
import { isUnresolvedBlocking, type TrackedFinding } from './findings/index.js';
import type { GatePass } from './machine/index.js';
import { type CheckSummary, isPreExisting, signatureOf } from './rules/index.js';

/** A result that belongs to exactly one content and one configuration. */
export interface ResultFor {
  readonly tree: string;
  readonly configHash: string;
}

export interface GateInput extends ResultFor {
  readonly worktree: { readonly tree: string; readonly clean: boolean };
  readonly refsMoved: boolean;
  readonly openBlockingQuestions: number;
  /** The latest conclusive review of the job. */
  readonly review: (ResultFor & { readonly ready: boolean }) | null;
  readonly findings: readonly TrackedFinding[];
  readonly requiredChecks: readonly string[];
  readonly noChecksAccepted: boolean;
  /** The latest complete run of the checks. */
  readonly checks: (ResultFor & { readonly results: readonly CheckSummary[] }) | null;
  readonly baseline: readonly CheckSummary[];
  readonly waivers: readonly { readonly checkName: string; readonly failureSignature: string }[];
  readonly allowWaivingNewFailures: boolean;
  readonly finalReviewRequired: boolean;
  /** The latest conclusive independent review. */
  readonly finalReview: (ResultFor & { readonly ready: boolean }) | null;
}

export type GateRule = 'G1' | 'G2' | 'G3' | 'G4' | 'G5' | 'G6' | 'G7' | 'G8';
export type GateStep =
  | { readonly kind: 'PASS'; readonly pass: GatePass }
  | { readonly kind: 'STALE' }
  | { readonly kind: 'WAIT_FOR_ANSWERS' }
  | { readonly kind: 'FINAL_REVIEW' }
  | { readonly kind: 'WAIVER'; readonly checks: readonly CheckSummary[] }
  | { readonly kind: 'BLOCK'; readonly reason: ReasonCode; readonly detail: string };
export interface GateDecision {
  /** Every rule that does not hold, so that people see all of them. */
  readonly failed: readonly GateRule[];
  /** What the most urgent one asks for. */
  readonly next: GateStep;
}

/**
 * Decides whether a job may be called ready. Every rule must hold for the same tree and
 * configuration. This is the only place that creates a `GatePass`.
 */
export function evaluateGate(input: GateInput): GateDecision {
  const { tree, configHash, checks, worktree } = input;
  const isFor = (result: ResultFor | null): boolean =>
    result !== null && result.tree === tree && result.configHash === configHash;
  const results = checks !== null && isFor(checks) ? checks.results : null;

  const missing = input.requiredChecks.filter(
    (name) => !results?.some((r) => r.checkName === name && r.outcome !== 'SKIPPED'),
  );
  const notPassed = (results ?? []).filter(
    (r) => input.requiredChecks.includes(r.checkName) && r.outcome !== 'PASSED',
  );
  const isWaived = (check: CheckSummary): boolean =>
    (input.allowWaivingNewFailures || isPreExisting(check, input.baseline)) &&
    input.waivers.some(
      (w) => w.checkName === check.checkName && w.failureSignature === signatureOf(check),
    );
  const unwaived = notPassed.filter((check) => !isWaived(check));
  const block = (reason: ReasonCode, detail: string): GateStep => ({
    kind: 'BLOCK',
    reason,
    detail,
  });

  // A fresh independent review settles a doubt about the last one. If that has been done, the
  // records contradict each other.
  const reviewAgain: GateStep =
    isFor(input.finalReview) && input.finalReview?.ready === true
      ? block('AMBIGUOUS_STATE', 'the review and the findings contradict each other')
      : { kind: 'FINAL_REVIEW' };

  // Most urgent first. Moved branches come before anything that costs a model call.
  const rules: readonly (readonly [GateRule, boolean, () => GateStep])[] = [
    [
      'G1',
      worktree.clean && worktree.tree === tree,
      () => block('AMBIGUOUS_STATE', 'the worktree is not the reviewed content'),
    ],
    ['G8', !input.refsMoved, () => ({ kind: 'STALE' })],
    ['G4', input.openBlockingQuestions === 0, () => ({ kind: 'WAIT_FOR_ANSWERS' })],
    ['G2', isFor(input.review) && input.review?.ready === true, () => reviewAgain],
    ['G3', !input.findings.some(isUnresolvedBlocking), () => reviewAgain],
    [
      'G6',
      input.requiredChecks.length > 0 || input.noChecksAccepted,
      () => block('CHECKS_NOT_CONFIGURED', 'no required check is configured'),
    ],
    [
      'G5',
      missing.length === 0 && unwaived.length === 0,
      () =>
        missing.length > 0
          ? block('CHECK_INFRASTRUCTURE', `no result for this content: ${missing.join(', ')}`)
          : { kind: 'WAIVER', checks: unwaived },
    ],
    [
      'G7',
      !input.finalReviewRequired || (isFor(input.finalReview) && input.finalReview?.ready === true),
      () => ({ kind: 'FINAL_REVIEW' }),
    ],
  ];
  const failing = rules.filter(([, holds]) => !holds);
  const first = failing[0];
  return {
    failed: failing.map(([name]) => name),
    next: first ? first[2]() : { kind: 'PASS', pass: { tree, configHash } as unknown as GatePass },
  };
}
