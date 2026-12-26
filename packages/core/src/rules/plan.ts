import type { ImplementationReport, RemediationPlan } from '@reviewloop/contracts';
import { isDispute, type TrackedFinding } from '../findings/index.js';
import {
  duplicatesIn,
  hasBlockingQuestion,
  pathProblems,
  type Problems,
  questionProblems,
} from './common.js';

/** Contradictions in a plan. An empty list means that it can be carried out or answered. */
export function planProblems(
  plan: RemediationPlan,
  context: {
    /** Every finding of the job. */
    readonly findings: readonly TrackedFinding[];
    /** The findings the planner had to decide on. */
    readonly given: readonly TrackedFinding[];
    readonly answeredTopics: ReadonlySet<string>;
  },
): Problems {
  const given = new Map(context.given.map((f) => [f.ref, f]));
  const known = new Set(context.findings.map((f) => f.ref));
  const decided = plan.dispositions.map((d) => d.findingId);
  const decisions = new Map(plan.dispositions.map((d) => [d.findingId, d.disposition]));
  const targeted = plan.targets.flatMap((t) => t.findingIds);
  const waiting = hasBlockingQuestion(plan.questions);

  const dispositions = plan.dispositions.flatMap((d) => {
    const where = `disposition of ${JSON.stringify(d.findingId)}`;
    const finding = given.get(d.findingId);
    if (!finding) return [`${where}: this is not one of the findings to plan for`];
    const problems: string[] = [];
    if (
      d.disposition === 'NEEDS_CLARIFICATION' &&
      !plan.questions.some((q) => q.blocking && q.findingId === d.findingId)
    ) {
      problems.push(`${where}: NEEDS_CLARIFICATION needs a blocking question with this findingId`);
    }
    if (d.disposition === 'DUPLICATE') {
      const other = d.duplicateOf;
      if (other === null || other === d.findingId || !known.has(other)) {
        problems.push(`${where}: duplicateOf must name another finding`);
      } else if (decisions.get(other) === 'DUPLICATE') {
        problems.push(`${where}: duplicateOf must not be a duplicate itself`);
      }
    }
    if (d.disposition !== 'VALID' && d.disposition !== 'NEEDS_CLARIFICATION') {
      if (finding.record.body.origin === 'check') {
        problems.push(`${where}: a failed check must be VALID or NEEDS_CLARIFICATION`);
      } else if (finding.userDecision !== null && isDispute(d.disposition, finding)) {
        problems.push(`${where}: the user decided that this must be fixed`);
      }
    }
    if (!waiting && d.disposition === 'VALID' && !targeted.includes(d.findingId)) {
      problems.push(`${where}: a VALID finding needs a target`);
    }
    return problems;
  });

  return [
    ...context.given
      .filter((f) => !decided.includes(f.ref))
      .map((f) => `dispositions: ${f.ref} is missing; every finding needs one`),
    ...duplicatesIn(decided).map((ref) => `dispositions: ${ref} is listed twice`),
    ...dispositions,
    ...[...new Set(targeted)]
      .filter((ref) => decisions.get(ref) !== 'VALID')
      .map((ref) => `targets: ${JSON.stringify(ref)} has no disposition VALID`),
    ...plan.targets.flatMap((t) =>
      pathProblems(
        t.changes.map((c) => c.path),
        'targets',
      ),
    ),
    ...questionProblems(plan.questions, context),
  ];
}

export function implementationProblems(
  report: ImplementationReport,
  context: {
    readonly findings: readonly TrackedFinding[];
    readonly answeredTopics: ReadonlySet<string>;
  },
): Problems {
  const planned = context.findings.filter((f) => f.record.status === 'IN_PROGRESS');
  const refs = new Set(planned.map((f) => f.ref));
  const addressed = report.addressed.map((a) => a.findingId);
  return [
    ...addressed
      .filter((ref) => !refs.has(ref))
      .map((ref) => `addressed: ${JSON.stringify(ref)} is not in the plan`),
    ...duplicatesIn(addressed).map((ref) => `addressed: ${ref} is listed twice`),
    ...pathProblems(report.changedFiles, 'changedFiles'),
    ...questionProblems(report.questions, context),
  ];
}
