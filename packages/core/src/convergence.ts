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

/** Whether changes of the implementer must not become a checkpoint. */
export function stopBeforeCheckpoint(
  change: {
    readonly files: number;
    readonly lines: number;
    readonly tree: string;
  },
  /** Every content the job had before the implementer started. */
  earlierTrees: readonly string[],
  limits: { readonly maxChangedFiles: number; readonly maxChangedLines: number },
): Stop | null {
  const { files, lines, tree } = change;
  if (files > limits.maxChangedFiles || lines > limits.maxChangedLines) {
    return {
      reason: 'BROAD_EDIT',
      detail: `${files} files and ${lines} lines were changed at once, more than ${limits.maxChangedFiles} files or ${limits.maxChangedLines} lines`,
    };
  }
  return earlierTrees.includes(tree)
    ? { reason: 'OSCILLATION', detail: 'the fix brings back an earlier version of the code' }
    : null;
}

/**
 * Whether the job has worked for too long. Interrupted attempts do not count, because nobody knows
 * when they ended, and time in which the job waits does not either.
 */
export function stopBeforeStage(
  job: { readonly limits: Readonly<Record<string, number>> },
  attempts: readonly {
    readonly status: string;
    readonly createdAt: number;
    readonly finishedAt: number | null;
  }[],
): Stop | null {
  const limit = job.limits['jobActiveTime'];
  const active = attempts
    .filter((a) => a.status !== 'INTERRUPTED' && a.finishedAt !== null)
    .reduce((sum, a) => sum + (a.finishedAt ?? 0) - a.createdAt, 0);
  return limit !== undefined && active >= limit
    ? {
        reason: 'JOB_TIME_LIMIT',
        detail: `it has worked for ${Math.round(active / 60_000)} minutes`,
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
