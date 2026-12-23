import {
  compareSeverity,
  type Disposition,
  type FindingStatus,
  type Severity,
} from '@reviewloop/contracts';
import type { FindingHistoryRecord, FindingRecord } from '../ports/index.js';
import { isClosed } from './lifecycle.js';

/** A finding with what its history says about it. */
export interface TrackedFinding {
  readonly record: FindingRecord;
  /** How agents and people refer to it. */
  readonly ref: string;
  /** The planner's objection that no reviewer has answered yet. */
  readonly dispute: { readonly disposition: Disposition; readonly rationale: string } | null;
  /** The user's decision, which no agent may overturn. */
  readonly userDecision: FindingStatus | null;
}

export const refOf = ({ number }: Pick<FindingRecord, 'number'>): string => `F${number}`;

/** `history` must be the history of this finding, oldest first. */
export function track(
  record: FindingRecord,
  history: readonly FindingHistoryRecord[],
): TrackedFinding {
  let dispute: TrackedFinding['dispute'] = null;
  let userDecision: FindingStatus | null = null;
  for (const { actor, disposition, rationale, toStatus, fromStatus } of history) {
    if (actor === 'planner') {
      dispute =
        fromStatus === toStatus && disposition !== null && disposition !== 'NEEDS_CLARIFICATION'
          ? { disposition, rationale: rationale ?? '' }
          : null;
    } else dispute = null;
    if (actor === 'user') userDecision = toStatus;
  }
  return { record, ref: refOf(record), dispute, userDecision };
}

/** Whether a problem goes to the planner. The others are only reported. */
export const isActionable = (
  finding: { readonly blocking: boolean; readonly severity: Severity },
  minimum: Severity,
): boolean => finding.blocking || compareSeverity(finding.severity, minimum) >= 0;

export const isUnresolvedBlocking = ({ record }: TrackedFinding): boolean =>
  record.blocking && !isClosed(record.status);

/** What the planner has to decide on: open, worth fixing, and not just claimed as fixed. */
export const needsPlanning = ({ record }: TrackedFinding, minimum: Severity): boolean =>
  !isClosed(record.status) && record.status !== 'RESOLVED' && isActionable(record, minimum);

/** What a reviewer has to assess. Check failures are judged by running the check. */
export const needsAssessment = ({ record }: TrackedFinding): boolean =>
  !isClosed(record.status) && record.body.origin === 'review';
