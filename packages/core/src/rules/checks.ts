import type { CheckOutcome } from '@reviewloop/contracts';
import type { CheckFailure } from '../findings/index.js';

export interface CheckSummary {
  readonly checkName: string;
  readonly required: boolean;
  readonly outcome: CheckOutcome;
  readonly exitCode: number | null;
  readonly failureSignature: string | null;
}

const failed = ({ outcome }: CheckSummary): boolean =>
  outcome === 'FAILED' || outcome === 'TIMED_OUT';

/** Identifies one way in which a check fails. */
export const signatureOf = (check: CheckSummary): string =>
  check.failureSignature ?? `${check.checkName}:${check.outcome}:${check.exitCode ?? 'none'}`;

/** Whether the unmodified source failed this check in the same way. */
export const isPreExisting = (check: CheckSummary, baseline: readonly CheckSummary[]): boolean =>
  failed(check) &&
  baseline.some(
    (b) => failed(b) && b.checkName === check.checkName && signatureOf(b) === signatureOf(check),
  );

/** Failures of required checks that the change under review introduced. */
export const newFailures = (
  results: readonly CheckSummary[],
  baseline: readonly CheckSummary[],
): CheckFailure[] =>
  results
    .filter((r) => r.required && failed(r) && !isPreExisting(r, baseline))
    .map((r) => ({
      checkName: r.checkName,
      failureSignature: signatureOf(r),
      summary: `"${r.checkName}" ${r.outcome === 'TIMED_OUT' ? 'timed out' : `failed with exit code ${r.exitCode ?? 'unknown'}`} (${signatureOf(r)})`,
    }));
