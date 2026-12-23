import {
  compareSeverity,
  type Disposition,
  type FindingStatus,
  type ImplementationReport,
  type RemediationPlan,
  type ReviewResult,
  type Severity,
} from '@reviewloop/contracts';
import type { FindingActor, FindingRecord } from '../ports/index.js';
import { checkFingerprint } from './identity.js';
import { canMove, isClosed } from './lifecycle.js';
import type { Match, ReportedCandidate } from './match.js';
import { isActionable, type TrackedFinding } from './track.js';

type FindingFields = Pick<
  FindingRecord,
  | 'severity'
  | 'category'
  | 'blocking'
  | 'file'
  | 'symbol'
  | 'startLine'
  | 'endLine'
  | 'title'
  | 'body'
  | 'fingerprint'
>;
export type FindingPatch = Partial<FindingFields> &
  Partial<Pick<FindingRecord, 'attemptCount' | 'disputeCount'>>;

/** One step in the life of a finding. Every step leaves a row in its history. */
export interface FindingChange {
  readonly id: FindingRecord['id'];
  readonly from: FindingStatus;
  readonly to: FindingStatus;
  readonly patch: FindingPatch;
  readonly actor: FindingActor;
  readonly disposition: Disposition | null;
  readonly rationale: string | null;
  readonly evidence: string | null;
}
export interface NewFinding extends FindingFields {
  readonly status: 'OPEN' | 'DEFERRED';
  readonly actor: FindingActor;
  readonly possibleDuplicates: Match['possibleDuplicates'];
}
export interface FindingChanges {
  readonly created: readonly NewFinding[];
  readonly changes: readonly FindingChange[];
  /** Findings that a reviewer maintained twice. The user decides. */
  readonly escalated: readonly TrackedFinding[];
  readonly duplicates: readonly { readonly id: string; readonly of: string }[];
}

/** Collects steps, following each finding's status and refusing an illegal one. */
class Changes {
  readonly created: NewFinding[] = [];
  readonly changes: FindingChange[] = [];
  readonly escalated: TrackedFinding[] = [];
  readonly duplicates: { id: string; of: string }[] = [];
  readonly #status = new Map<string, FindingStatus>();

  constructor(private readonly actor: FindingActor) {}

  statusOf({ record }: TrackedFinding): FindingStatus {
    return this.#status.get(record.id) ?? record.status;
  }

  move(
    finding: TrackedFinding,
    to: FindingStatus,
    more: Partial<Pick<FindingChange, 'patch' | 'disposition' | 'rationale' | 'evidence'>> = {},
  ): void {
    const from = this.statusOf(finding);
    if (!canMove(from, to)) throw new Error(`${finding.ref} cannot go from ${from} to ${to}`);
    this.#status.set(finding.record.id, to);
    this.changes.push({
      id: finding.record.id,
      from,
      to,
      patch: {},
      actor: this.actor,
      disposition: null,
      rationale: null,
      evidence: null,
      ...more,
    });
  }

  /** A note without a change of status. */
  note(finding: TrackedFinding, more: Parameters<Changes['move']>[2]): void {
    this.move(finding, this.statusOf(finding), more);
  }

  confirmFixed(finding: TrackedFinding, evidence: string): void {
    if (this.statusOf(finding) !== 'RESOLVED') this.move(finding, 'RESOLVED');
    this.move(finding, 'VERIFIED', { evidence });
  }
}

const byRef = (findings: readonly TrackedFinding[]): ReadonlyMap<string, TrackedFinding> =>
  new Map(findings.map((f) => [f.ref, f]));
function lookup(map: ReadonlyMap<string, TrackedFinding>, ref: string): TrackedFinding {
  const found = map.get(ref);
  // Reports are checked for unknown references before they get here.
  if (!found) throw new Error(`unknown finding ${ref}`);
  return found;
}

const moreSevere = (a: Severity, b: Severity): Severity => (compareSeverity(a, b) >= 0 ? a : b);
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

export const MAX_DISPUTES = 2;

/** Applies a conclusive review. The report must have passed `checkReview`. */
export function applyReview(
  report: ReviewResult,
  context: {
    readonly findings: readonly TrackedFinding[];
    /** For each entry of `report.findings`. */
    readonly candidates: readonly ReportedCandidate[];
    readonly matches: readonly Match[];
    readonly minimumSeverity: Severity;
  },
): FindingChanges {
  const result = new Changes('reviewer');
  const refs = byRef(context.findings);
  const ids = new Map(context.findings.map((f) => [f.record.id as string, f]));

  for (const { findingId, assessment, evidence } of report.previousFindings) {
    const finding = lookup(refs, findingId);
    const maintain = (): void => {
      if (finding.dispute === null) {
        const status = result.statusOf(finding);
        result.move(finding, status === 'RESOLVED' ? 'REOPENED' : status, { evidence });
        return;
      }
      const disputeCount = finding.record.disputeCount + 1;
      const ask = disputeCount >= MAX_DISPUTES;
      result.move(finding, ask ? 'NEEDS_INPUT' : result.statusOf(finding), {
        patch: { disputeCount },
        evidence,
      });
      if (ask) result.escalated.push(finding);
    };
    switch (assessment) {
      case 'FIXED':
        result.confirmFixed(finding, evidence);
        break;
      case 'DISPUTE_ACCEPTED':
        result.move(finding, 'REJECTED', {
          disposition: finding.dispute?.disposition ?? null,
          rationale: finding.dispute?.rationale ?? null,
          evidence,
        });
        break;
      case 'STILL_PRESENT':
      case 'DISPUTE_REJECTED':
        maintain();
        break;
      case 'NOT_ASSESSED':
        break;
    }
  }

  report.findings.forEach((reported, i) => {
    const candidate = context.candidates[i];
    const match = context.matches[i];
    if (!candidate || !match) throw new Error('every reported finding needs a match');
    const fields: FindingFields = {
      severity: reported.severity,
      category: reported.category,
      blocking: reported.blocking,
      file: reported.file,
      symbol: reported.symbol,
      startLine: reported.startLine,
      endLine: reported.endLine,
      title: reported.title,
      fingerprint: candidate.fingerprint,
      body: {
        origin: 'review',
        checkName: null,
        reporterId: reported.reporterId,
        description: reported.description,
        evidence: reported.evidence,
        recommendation: reported.recommendation,
        confidence: reported.confidence,
      },
    };
    const actionable = isActionable(reported, context.minimumSeverity);
    const existing = match.existingId === null ? undefined : ids.get(match.existingId);
    if (!existing) {
      result.created.push({
        ...fields,
        status: actionable ? 'OPEN' : 'DEFERRED',
        actor: 'reviewer',
        possibleDuplicates: match.possibleDuplicates,
      });
      return;
    }
    const { record, userDecision } = existing;
    // A failed check is described by its own output, not by a reviewer.
    if (record.body.origin === 'check') return;
    // A later report may make a finding more serious, never less.
    const patch: FindingPatch = {
      ...fields,
      severity: moreSevere(reported.severity, record.severity),
      blocking: reported.blocking || record.blocking,
    };
    const status = result.statusOf(existing);
    if (!isClosed(status)) {
      result.move(existing, status === 'RESOLVED' ? 'REOPENED' : status, {
        patch,
        evidence: reported.evidence,
      });
      return;
    }
    const isNews = plain(reported.evidence) !== plain(record.body.evidence);
    if (userDecision !== null || !isNews || !actionable) {
      result.note(existing, {
        rationale: userDecision === null ? 'reported again' : 'reported again; the user decided',
        evidence: reported.evidence,
      });
      return;
    }
    result.move(existing, 'REOPENED', { patch, evidence: reported.evidence });
  });
  return result;
}

const agrees = (disposition: Disposition): boolean => disposition === 'VALID';

/** Whether this answer of the planner needs a reviewer's or the user's consent. */
export const isDispute = (disposition: Disposition, { record }: TrackedFinding): boolean =>
  disposition === 'NON_BLOCKING'
    ? record.blocking
    : !agrees(disposition) && disposition !== 'NEEDS_CLARIFICATION';

/**
 * Applies a plan that passed `checkPlan`. A plan that asks a blocking question is not `conclusive`:
 * it only marks the findings it asks about.
 */
export function applyPlan(
  plan: RemediationPlan,
  findings: readonly TrackedFinding[],
  conclusive: boolean,
): FindingChanges {
  const result = new Changes('planner');
  const refs = byRef(findings);
  for (const { findingId, disposition, rationale, duplicateOf } of plan.dispositions) {
    const finding = lookup(refs, findingId);
    const more = { disposition, rationale };
    if (disposition === 'NEEDS_CLARIFICATION') result.move(finding, 'NEEDS_INPUT', more);
    else if (!conclusive) continue;
    else if (agrees(disposition)) {
      if (result.statusOf(finding) !== 'VALIDATED') result.move(finding, 'VALIDATED', more);
      result.move(finding, 'IN_PROGRESS');
    } else if (isDispute(disposition, finding)) {
      result.note(finding, more);
      if (disposition === 'DUPLICATE' && duplicateOf !== null) {
        result.duplicates.push({ id: finding.record.id, of: lookup(refs, duplicateOf).record.id });
      }
    } else result.move(finding, 'DEFERRED', more);
  }
  return result;
}

const inProgress = (findings: readonly TrackedFinding[]): readonly TrackedFinding[] =>
  findings.filter((f) => f.record.status === 'IN_PROGRESS');

/** The plan could not be carried out: its findings go back to the planner. */
export function applyInfeasible(findings: readonly TrackedFinding[]): FindingChanges {
  const result = new Changes('implementer');
  for (const finding of inProgress(findings)) result.move(finding, 'VALIDATED');
  return result;
}

/** Every planned finding counts one attempt, also when nothing was changed. */
export function applyImplementation(
  report: ImplementationReport,
  findings: readonly TrackedFinding[],
  changedAnything: boolean,
): FindingChanges {
  const result = new Changes('implementer');
  const summaries = new Map(report.addressed.map((a) => [a.findingId, a.summary]));
  for (const finding of inProgress(findings)) {
    const summary = summaries.get(finding.ref);
    const claimed = changedAnything && summary !== undefined;
    result.move(finding, claimed ? 'RESOLVED' : 'VALIDATED', {
      patch: { attemptCount: finding.record.attemptCount + 1 },
      rationale: summary ?? 'not addressed',
    });
  }
  return result;
}

export interface CheckFailure {
  readonly checkName: string;
  readonly failureSignature: string;
  readonly summary: string;
}

/** Turns new failures of required checks into findings, and closes the ones that are gone. */
export function applyChecks(
  failures: readonly CheckFailure[],
  findings: readonly TrackedFinding[],
): FindingChanges {
  const result = new Changes('engine');
  const known = findings.filter((f) => f.record.body.origin === 'check');
  const failing = new Map(
    failures.map((f) => [checkFingerprint(f.checkName, f.failureSignature), f]),
  );
  for (const finding of known) {
    const { fingerprint, status, body } = finding.record;
    const failure = failing.get(fingerprint);
    if (failure === undefined) {
      if (!isClosed(status)) {
        result.confirmFixed(finding, `the failure of "${body.checkName ?? ''}" is gone`);
      }
    } else if (status === 'RESOLVED' || isClosed(status)) {
      result.move(finding, 'REOPENED', { evidence: failure.summary });
    }
  }
  for (const [fingerprint, failure] of failing) {
    if (known.some((f) => f.record.fingerprint === fingerprint)) continue;
    result.created.push({
      status: 'OPEN',
      severity: 'HIGH',
      category: 'VALIDATION',
      blocking: true,
      file: null,
      symbol: null,
      startLine: null,
      endLine: null,
      title: `Check "${failure.checkName}" fails`,
      fingerprint,
      body: {
        origin: 'check',
        checkName: failure.checkName,
        reporterId: null,
        description: 'This check passed, or failed differently, on the original source.',
        evidence: failure.summary,
        recommendation: '',
        confidence: null,
      },
      actor: 'engine',
      possibleDuplicates: [],
    });
  }
  return result;
}

/** Choices of the question about a finding that planner and reviewer cannot agree on. */
export const DISPUTE_CHOICES = {
  fix: 'VALIDATED',
  reject: 'REJECTED',
  defer: 'DEFERRED',
} as const satisfies Record<string, FindingStatus>;
export type DisputeChoice = keyof typeof DISPUTE_CHOICES;

export function applyUserDecision(
  finding: TrackedFinding,
  choice: DisputeChoice,
  rationale: string | null,
): FindingChanges {
  const result = new Changes('user');
  result.move(finding, DISPUTE_CHOICES[choice], { rationale });
  return result;
}
