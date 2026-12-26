import {
  agentOutputSchemas,
  type AgentRole,
  type ReviewKind,
  ReviewResult,
  type Stage,
} from '@reviewloop/contracts';
import { stopBeforeIteration } from '../../convergence.js';
import { isClosed, isUnresolvedBlocking, needsAssessment } from '../../findings/index.js';
import type { MachineEvent } from '../../machine/index.js';
import type { JobRecord, MapPlace, ReviewRecord, Snapshot } from '../../ports/index.js';
import {
  assessReview,
  hasBlockingQuestion,
  isRepositoryPath,
  type ReviewAssessment,
} from '../../rules/index.js';
import { runAgent } from '../agent-stage.js';
import { applyEvent, inRun, stopEvent } from '../commit.js';
import {
  answersSection,
  checksSection,
  conventionsSections,
  diffSection,
  findingsSection,
  reportSection,
  trustedContext,
} from '../context.js';
import { loadFindings, relocate, saveFindingChanges } from '../findings.js';
import {
  answeredTopics,
  askQuestions,
  blockedReviewQuestion,
  disputeQuestion,
} from '../questions.js';
import type { RunContext, StageHandler } from '../types.js';
import { cleanWorktree, pinsOf, worktreeOf } from '../worktree.js';
import { latestRun } from './checks.js';

const KINDS = {
  INITIAL: { stage: 'INITIAL_REVIEW', role: 'initialReview' },
  FOLLOW_UP: { stage: 'FOLLOW_UP_REVIEW', role: 'followUp' },
  FINAL: { stage: 'FINAL_VERIFICATION', role: 'finalVerification' },
} as const satisfies Record<ReviewKind, { stage: Stage; role: AgentRole }>;

export const isConclusive = ({ effectiveVerdict }: ReviewRecord): boolean =>
  effectiveVerdict === 'READY_TO_MERGE' || effectiveVerdict === 'CHANGES_REQUIRED';

/** The last review that said something about findings, even if the user then had to decide. */
const lastApplied = ({ store }: Pick<RunContext, 'store'>, job: JobRecord) =>
  store.reports
    .reviewsByJob(job.id)
    .findLast(
      ({ report }) =>
        (report.verdict === 'READY_TO_MERGE' || report.verdict === 'CHANGES_REQUIRED') &&
        !hasBlockingQuestion(report.questions),
    );

/**
 * A review that required changes, but could not start an iteration because of a limit. Raising the
 * limit continues from it. Another review would cost quota and could say something else.
 */
function unusedReview(
  { store }: RunContext,
  job: JobRecord,
  kind: ReviewKind,
  { tree }: Snapshot,
): ReviewRecord | undefined {
  const last = store.reports.reviewsByJob(job.id).at(-1);
  if (last?.kind !== kind || last.tree !== tree || last.effectiveVerdict !== 'CHANGES_REQUIRED') {
    return undefined;
  }
  const iteration = store.iterations.listByJob(job.id).at(-1)?.id ?? null;
  return store.attempts.get(last.attemptId)?.iterationId === iteration ? last : undefined;
}

const accepted = (
  kind: ReviewKind,
  verdict: 'READY_TO_MERGE' | 'CHANGES_REQUIRED',
  unresolvedBlocking: number,
): MachineEvent =>
  kind === 'FINAL'
    ? { type: 'FINAL_REVIEW_ACCEPTED', verdict }
    : { type: 'REVIEW_ACCEPTED', verdict, unresolvedBlocking };

/**
 * Reviews the content of the worktree and moves the job on. Returns true only for a final review
 * that passed: the gate then decides again.
 */
export async function review(
  context: RunContext,
  job: JobRecord,
  kind: ReviewKind,
  before: Snapshot,
): Promise<boolean> {
  const { store, workspace, config, clock, ids } = context;
  const { stage, role } = KINDS[kind];
  const { tree } = before;

  if (unusedReview(context, job, kind, before)) {
    inRun(context, { stage }, (current) => {
      const stop = stopBeforeIteration(current, loadFindings(context, job.id));
      applyEvent(
        context,
        current,
        stop ? stopEvent(stop.reason, stop.detail) : accepted(kind, 'CHANGES_REQUIRED', 0),
        { tree },
      );
    });
    return false;
  }

  const path = worktreeOf(job);
  const { mergeBase } = pinsOf(job);
  const findings = loadFindings(context, job.id);
  const questions = store.questions.listByJob(job.id);
  const previous = lastApplied(context, job);
  const mapPlace: MapPlace = previous
    ? await workspace.locationMap(path, previous.tree, tree)
    : (place) => place;
  const deletedFiles = new Set(
    (await workspace.changes(path, mergeBase, tree))
      .filter((c) => c.kind === 'deleted')
      .map((c) => c.path),
  );
  const isCheck = (f: (typeof findings)[number]): boolean => f.record.body.origin === 'check';
  const open = findings.filter((f) => !isClosed(f.record.status));
  const lastPlan = store.reports.plansByJob(job.id).at(-1);
  const lastReport = store.reports.implementationsByJob(job.id).at(-1);

  const outcome = await runAgent(context, {
    stage,
    role,
    worktree: path,
    before,
    access: 'read-only',
    timeoutMs: config.timeouts.review,
    context: trustedContext(context, job, role, before),
    untrusted: [
      ...(await conventionsSections(context, job)),
      await diffSection(context, job, 'Diff of the whole branch', mergeBase, tree),
      ...(kind === 'FOLLOW_UP' && previous && previous.tree !== tree
        ? [await diffSection(context, job, 'Diff of the last iteration', previous.tree, tree)]
        : []),
      ...findingsSection(context, job, 'Open findings to assess', open.filter(needsAssessment)),
      ...findingsSection(context, job, 'Open findings from failed checks', open.filter(isCheck)),
      ...findingsSection(
        context,
        job,
        'Closed findings',
        findings.filter((f) => isClosed(f.record.status)),
      ),
      ...(kind === 'FOLLOW_UP'
        ? [
            ...(lastPlan ? [reportSection('The last plan', lastPlan.plan)] : []),
            ...(lastReport
              ? [reportSection('The last report of the implementer', lastReport.report)]
              : []),
          ]
        : []),
      ...checksSection(context, latestRun(context, job, tree)),
      ...answersSection(questions),
    ],
    schema: ReviewResult,
    jsonSchema: agentOutputSchemas.review,
    check: async (report) => {
      const files = report.findings.flatMap((f) =>
        f.file !== null && isRepositoryPath(f.file) ? [f.file] : [],
      );
      const assessment = assessReview(report, {
        tree,
        findings,
        changedSinceLastReview: previous !== undefined && previous.tree !== tree,
        files: await workspace.readFiles(path, tree, [...new Set(files)]),
        deletedFiles,
        answeredTopics: answeredTopics(questions),
        minimumSeverity: config.workflow.minimumActionableSeverity,
        thresholds: config.findings,
        mapPlace,
      });
      return assessment.ok ? { value: assessment } : { problems: assessment.problems };
    },
  });
  const { attemptId, report, servedModel } = outcome;
  const { verdict, changes }: Extract<ReviewAssessment, { ok: true }> = outcome.value;
  const attempt = { id: attemptId, result: { status: 'SUCCEEDED', servedModel } } as const;

  return inRun(context, { stage, attemptId }, (current) => {
    const reviewId = ids.next('review');
    store.reports.insertReview({
      id: reviewId,
      attemptId,
      jobId: job.id,
      kind,
      tree,
      configHash: job.configHash,
      reportedVerdict: report.verdict,
      effectiveVerdict: verdict,
      report,
      createdAt: clock.now(),
    });
    if (changes) {
      saveFindingChanges(context, job.id, changes, { attemptId, reviewId });
      if (previous) relocate(context, findings, changes, mapPlace);
    }
    const asked = askQuestions(
      context,
      job.id,
      attemptId,
      [
        ...report.questions,
        ...(changes?.escalated ?? []).map(disputeQuestion),
        ...(verdict === 'BLOCKED' && !hasBlockingQuestion(report.questions)
          ? [blockedReviewQuestion(report.summary)]
          : []),
      ],
      findings,
    );
    if (verdict === 'BLOCKED' || verdict === 'NEEDS_INPUT') {
      applyEvent(context, current, { type: 'QUESTION_RAISED', questionIds: asked }, { attempt });
      return false;
    }

    const patch = kind === 'FINAL' ? { finalReviewCount: current.finalReviewCount + 1 } : {};
    if (kind === 'FINAL' && verdict === 'READY_TO_MERGE') {
      store.attempts.finish(attempt.id, attempt.result, clock.now());
      store.jobs.update(job.id, current.version, patch, clock.now());
      store.events.append({
        jobId: job.id,
        type: 'FINAL_REVIEW_PASSED',
        attemptId,
        payload: { tree },
        at: clock.now(),
      });
      return true;
    }
    const after = loadFindings(context, job.id);
    const stop = verdict === 'CHANGES_REQUIRED' ? stopBeforeIteration(current, after) : null;
    applyEvent(
      context,
      current,
      stop
        ? stopEvent(stop.reason, stop.detail)
        : accepted(kind, verdict, after.filter(isUnresolvedBlocking).length),
      { attempt, tree, patch },
    );
    return false;
  });
}

const reviewStage =
  (kind: 'INITIAL' | 'FOLLOW_UP'): StageHandler =>
  async (context, job) => {
    await review(context, job, kind, await cleanWorktree(context, job));
  };
export const initialReview = reviewStage('INITIAL');
export const followUpReview = reviewStage('FOLLOW_UP');
