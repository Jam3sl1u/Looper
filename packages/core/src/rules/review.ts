import type { ReviewResult, Severity, Verdict } from '@reviewloop/contracts';
import {
  applyReview,
  fingerprint,
  type FindingChanges,
  isActionable,
  isClosed,
  matchFindings,
  needsAssessment,
  type ReportedCandidate,
  type TrackedFinding,
} from '../findings/index.js';
import type { MapPlace } from '../ports/index.js';
import {
  duplicatesIn,
  hasBlockingQuestion,
  pathProblems,
  type Problems,
  questionProblems,
} from './common.js';

export interface ReviewContext {
  /** The tree the reviewer was given. */
  readonly tree: string;
  /** Every finding of the job, closed ones included. */
  readonly findings: readonly TrackedFinding[];
  /** The tree differs from the one in the last conclusive review. */
  readonly changedSinceLastReview: boolean;
  /** Text of the files the report mentions, or null for one that is not in the tree. */
  readonly files: ReadonlyMap<string, string | null>;
  /** Files that the reviewed branch deletes. */
  readonly deletedFiles: ReadonlySet<string>;
  readonly answeredTopics: ReadonlySet<string>;
  readonly minimumSeverity: Severity;
  readonly thresholds: {
    readonly sameThreshold: number;
    readonly possibleDuplicateThreshold: number;
  };
  readonly mapPlace: MapPlace;
}

export type ReviewAssessment =
  | { readonly ok: false; readonly problems: Problems }
  | {
      readonly ok: true;
      /** What the engine acts on. It can be stricter than the reviewer's verdict. */
      readonly verdict: Verdict;
      /** Null when the reviewer could not finish: nothing about findings changes then. */
      readonly changes: FindingChanges | null;
    };

function citedText(report: ReviewResult['findings'][number], text: string | null | undefined) {
  if (report.startLine === null || typeof text !== 'string') return null;
  return text
    .split('\n')
    .slice(report.startLine - 1, report.endLine ?? report.startLine)
    .join('\n');
}

function locationProblems(report: ReviewResult, context: ReviewContext): string[] {
  return report.findings.flatMap(({ reporterId, file, startLine, endLine }) => {
    const where = `finding ${JSON.stringify(reporterId)}`;
    if (file === null) {
      return startLine === null && endLine === null ? [] : [`${where}: lines need a file`];
    }
    const badPath = pathProblems([file], where);
    if (badPath.length > 0) return badPath;
    const text = context.files.get(file);
    if (typeof text !== 'string') {
      return context.deletedFiles.has(file)
        ? []
        : [`${where}: the file ${JSON.stringify(file)} does not exist`];
    }
    if (startLine === null) return endLine === null ? [] : [`${where}: endLine needs startLine`];
    const lineCount = text.split('\n').length;
    return (endLine ?? startLine) < startLine || startLine > lineCount
      ? [`${where}: lines ${startLine} to ${endLine ?? startLine} are not in the file`]
      : [];
  });
}

function previousProblems(report: ReviewResult, context: ReviewContext): string[] {
  const byRef = new Map(context.findings.map((f) => [f.ref, f]));
  const assessed = report.previousFindings.map((p) => p.findingId);
  const missing = context.findings
    .filter(needsAssessment)
    .filter((f) => !assessed.includes(f.ref))
    .map((f) => `previousFindings: ${f.ref} is missing; every open finding needs an assessment`);

  const wrong = report.previousFindings.flatMap(({ findingId, assessment }) => {
    const where = `previousFindings: ${JSON.stringify(findingId)}`;
    const finding = byRef.get(findingId);
    if (!finding) return [`${where} is not one of the findings you were given`];
    if (!needsAssessment(finding)) {
      return [
        finding.record.body.origin === 'check'
          ? `${where} is a failed check, which the engine judges itself; leave it out`
          : `${where} is closed; to report it again, use "findings" with new evidence`,
      ];
    }
    if (assessment.startsWith('DISPUTE_') && finding.dispute === null) {
      return [`${where}: nobody disputes it; answer FIXED or STILL_PRESENT`];
    }
    if (
      assessment === 'FIXED' &&
      finding.record.status !== 'RESOLVED' &&
      !context.changedSinceLastReview
    ) {
      return [`${where} cannot be fixed: nothing has changed since it was reported`];
    }
    if (
      assessment === 'NOT_ASSESSED' &&
      finding.record.blocking &&
      report.verdict === 'READY_TO_MERGE'
    ) {
      return [`${where} blocks and must be assessed before the verdict can be READY_TO_MERGE`];
    }
    return [];
  });
  return [
    ...missing,
    ...wrong,
    ...duplicatesIn(assessed).map((ref) => `previousFindings: ${ref} is listed twice`),
  ];
}

/**
 * Checks a review for contradictions, and works out the verdict and what it changes. A review can
 * be valid JSON and still not make sense; such a report goes back to the reviewer.
 */
export function assessReview(report: ReviewResult, context: ReviewContext): ReviewAssessment {
  const { findings, minimumSeverity } = context;
  const byRef = new Map(findings.map((f) => [f.ref, f]));
  const problems = [
    ...(report.reviewedContentHash === context.tree
      ? []
      : [`reviewedContentHash must be ${context.tree}, the content you were given`]),
    ...questionProblems(report.questions, context),
    ...locationProblems(report, context),
  ];

  // A reviewer who cannot finish does not have to be complete.
  if (report.verdict === 'BLOCKED' || hasBlockingQuestion(report.questions)) {
    if (problems.length > 0) return { ok: false, problems };
    return {
      ok: true,
      verdict: report.verdict === 'BLOCKED' ? 'BLOCKED' : 'NEEDS_INPUT',
      changes: null,
    };
  }
  if (report.verdict === 'NEEDS_INPUT') {
    problems.push('the verdict NEEDS_INPUT needs at least one blocking question');
  }
  problems.push(...previousProblems(report, context));

  const candidates = report.findings.map((reported): ReportedCandidate => {
    const existing =
      reported.existingFindingId === null ? null : byRef.get(reported.existingFindingId);
    if (existing === undefined || existing?.record.body.origin === 'check') {
      problems.push(
        `finding ${JSON.stringify(reported.reporterId)}: existingFindingId must be null or a finding of a reviewer`,
      );
    }
    return {
      ...reported,
      existingId: existing?.record.id ?? null,
      fingerprint: fingerprint(
        reported,
        citedText(reported, reported.file === null ? null : context.files.get(reported.file)),
      ),
    };
  });
  const matches = matchFindings(
    candidates,
    findings.filter((f) => f.record.body.origin === 'review').map((f) => f.record),
    { ...context.thresholds, mapPlace: context.mapPlace },
  );

  const settled = new Map(
    report.previousFindings
      .filter((p) => p.assessment === 'FIXED' || p.assessment === 'DISPUTE_ACCEPTED')
      .flatMap((p) => {
        const finding = byRef.get(p.findingId);
        return finding ? [[finding.record.id as string, p] as const] : [];
      }),
  );
  matches.forEach(({ existingId }, i) => {
    const contradicted = existingId === null ? undefined : settled.get(existingId);
    if (contradicted) {
      problems.push(
        `finding ${JSON.stringify(report.findings[i]?.reporterId)} is ${contradicted.findingId}, which you also assessed as ${contradicted.assessment}`,
      );
    }
  });
  if (problems.length > 0) return { ok: false, problems };

  const changes = applyReview(report, { findings, candidates, matches, minimumSeverity });

  // Judge the findings as they are after this review.
  const after = new Map(findings.map(({ record }) => [record.id as string, { ...record }]));
  for (const { id, to, patch } of changes.changes) {
    const record = after.get(id);
    if (record) after.set(id, { ...record, ...patch, status: to });
  }
  const open = [
    ...[...after.values()].filter((f) => !isClosed(f.status)),
    ...changes.created.filter((f) => !isClosed(f.status)),
  ];
  if (changes.escalated.length > 0) return { ok: true, verdict: 'NEEDS_INPUT', changes };
  if (report.verdict === 'READY_TO_MERGE' && !open.some((f) => f.blocking)) {
    return { ok: true, verdict: 'READY_TO_MERGE', changes };
  }
  if (!open.some((f) => f.status !== 'RESOLVED' && isActionable(f, minimumSeverity))) {
    return {
      ok: false,
      problems: [
        `the verdict ${report.verdict} needs a finding that is open and either blocks or is at least ${minimumSeverity}`,
      ],
    };
  }
  return { ok: true, verdict: 'CHANGES_REQUIRED', changes };
}
