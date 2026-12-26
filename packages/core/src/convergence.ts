import type { ReasonCode } from '@reviewloop/contracts';
import { isUnresolvedBlocking, type TrackedFinding } from './findings/index.js';

export interface Stop {
  readonly reason: ReasonCode;
  readonly detail: string;
}

/**
 * Whether the loop must stop instead of starting another iteration. Call it when a review requires
 * changes, with the findings as that review left them.
 */
export function stopBeforeIteration(
  job: { readonly iteration: number; readonly limits: Readonly<Record<string, number>> },
  findings: readonly TrackedFinding[],
): Stop | null {
  const attempts = job.limits['maxRepeatedFindingAttempts'] ?? 0;
  const repeated = findings.filter(
    (f) => isUnresolvedBlocking(f) && f.record.attemptCount >= attempts,
  );
  if (repeated.length > 0) {
    return {
      reason: 'REPEATED_FINDING',
      detail: `still present after ${attempts} fix attempts: ${repeated.map((f) => f.ref).join(', ')}`,
    };
  }
  const iterations = job.limits['maxIterations'] ?? 0;
  return job.iteration >= iterations
    ? {
        reason: 'MAX_ITERATIONS',
        detail: `changes are still required after ${iterations} iterations`,
      }
    : null;
}

/** Whether another independent review may still be paid for. */
export function stopBeforeFinalReview(job: {
  readonly finalReviewCount: number;
  readonly limits: Readonly<Record<string, number>>;
}): Stop | null {
  const limit = job.limits['maxFinalReviews'] ?? 0;
  return job.finalReviewCount >= limit
    ? { reason: 'FINAL_REVIEW_LIMIT', detail: `${limit} final reviews were already done` }
    : null;
}
