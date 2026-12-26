import type { CheckOutcome } from '@reviewloop/contracts';
import type { CheckFailure } from '../findings/index.js';
import { failingTests } from '../ports/index.js';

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

/** Whether the output did not name the failing tests, so that another failure may look the same. */
export const isCoarse = (check: CheckSummary): boolean =>
  failed(check) && failingTests(signatureOf(check)) === null;

/** The same failure, or only a part of it, because some of the failing tests were fixed. */
function isWithin(now: string, before: string): boolean {
  if (now === before) return true;
  const [a, b] = [failingTests(now), failingTests(before)];
  if (!a || !b || a.exitCode !== b.exitCode) return false;
  const known = new Set(b.tests);
  return a.tests.every((test) => known.has(test));
}

/** Whether the unmodified source failed this check in the same way. */
export const isPreExisting = (check: CheckSummary, baseline: readonly CheckSummary[]): boolean =>
  failed(check) &&
  baseline.some(
    (b) =>
      failed(b) &&
      b.checkName === check.checkName &&
      b.outcome === check.outcome &&
      isWithin(signatureOf(check), signatureOf(b)),
  );

const MAX_NAMED_TESTS = 5;

function describe(check: CheckSummary): string {
  const how =
    check.outcome === 'TIMED_OUT'
      ? 'timed out'
      : `failed with exit code ${check.exitCode ?? 'unknown'}`;
  const signature = signatureOf(check);
  const tests = failingTests(signature)?.tests;
  if (!tests) return `"${check.checkName}" ${how} (${signature})`;
  const more = tests.length - MAX_NAMED_TESTS;
  const named = tests.slice(0, MAX_NAMED_TESTS).join('; ');
  return `"${check.checkName}" ${how}: ${named}${more > 0 ? `; and ${more} more` : ''}`;
}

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
      summary: describe(r),
    }));
