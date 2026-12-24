import { stopBeforeFinalReview } from '../../convergence.js';
import { evaluateGate, type GateDecision } from '../../gate.js';
import type { MachineEvent } from '../../machine/index.js';
import type { JobRecord, ReviewRecord, Snapshot } from '../../ports/index.js';
import { finalReviewReasons } from '../../risk.js';
import { isPreExisting, signatureOf } from '../../rules/index.js';
import { granted, requestApproval } from '../approvals.js';
import { applyEvent, inRun, stopEvent } from '../commit.js';
import { loadFindings } from '../findings.js';
import { openBlocking } from '../questions.js';
import { type RunContext, type StageHandler, StageStop } from '../types.js';
import { cleanWorktree, expectedCommit, pinsOf, worktreeOf } from '../worktree.js';
import { baselineOf, latestRun } from './checks.js';
import { isConclusive, review } from './review.js';

/** Whether a branch is no longer where it was when the job started. */
export async function refsMoved(
  { store, workspace }: Pick<RunContext, 'store' | 'workspace'>,
  job: JobRecord,
): Promise<boolean> {
  const repository = store.repositories.get(job.repositoryId);
  if (!repository) throw new Error('the repository of the job is missing');
  const { sourceRef, baseRef } = job;
  const now = await workspace.currentRefs({ rootPath: repository.rootPath, sourceRef, baseRef });
  const { sourceCommit, baseCommit } = pinsOf(job);
  return now.source !== sourceCommit || now.base !== baseCommit;
}

const waiversOf = (context: RunContext, job: JobRecord) =>
  granted(context, job, 'WAIVER').flatMap(({ subject }) => {
    const { checkName, failureSignature } = subject;
    return typeof checkName === 'string' && typeof failureSignature === 'string'
      ? [{ checkName, failureSignature }]
      : [];
  });

async function decide(
  context: RunContext,
  job: JobRecord,
  { tree, headTree, head }: Snapshot,
): Promise<GateDecision> {
  const { store, workspace, config } = context;
  const { policy } = config.agents.finalVerification;
  const findings = loadFindings(context, job.id);
  const branch = await workspace.changes(worktreeOf(job), pinsOf(job).mergeBase, tree);
  const reasons = finalReviewReasons(
    { policy, triggers: config.riskTriggers, riskPaths: config.riskPaths },
    {
      iteration: job.iteration,
      changedPaths: branch.map((c) => c.path),
      changedLines: branch.reduce((sum, c) => sum + (c.lines ?? 0), 0),
      severities: findings.map((f) => f.record.severity),
    },
  );
  const reviews = store.reports.reviewsByJob(job.id).filter(isConclusive);
  const resultOf = (r: ReviewRecord | undefined) =>
    r ? { ...r, ready: r.effectiveVerdict === 'READY_TO_MERGE' } : null;
  const decision = evaluateGate({
    tree,
    configHash: job.configHash,
    worktree: { tree: headTree, clean: tree === headTree && head === expectedCommit(context, job) },
    refsMoved: await refsMoved(context, job),
    openBlockingQuestions: openBlocking(store.questions.listByJob(job.id)).length,
    review: resultOf(reviews.at(-1)),
    findings,
    requiredChecks: config.checks.filter((c) => c.required).map((c) => c.name),
    noChecksAccepted: store.repositories.get(job.repositoryId)?.noChecksAcceptedAt != null,
    checks: latestRun(context, job, tree) ?? null,
    baseline: baselineOf(context, job),
    waivers: waiversOf(context, job),
    allowWaivingNewFailures: config.validation.allowWaivingNewFailures,
    finalReviewRequired: reasons.length > 0,
    finalReview: resultOf(reviews.findLast((r) => r.kind === 'FINAL')),
  });
  inRun(context, { stage: 'FINAL_VERIFICATION' }, () => {
    store.events.append({
      jobId: job.id,
      type: 'GATE_EVALUATED',
      attemptId: null,
      payload: { tree, failed: decision.failed, finalReviewReasons: reasons },
      at: context.clock.now(),
    });
  });
  return decision;
}

/**
 * The only way to READY_TO_MERGE. Evaluates the gate, does what it asks for, and evaluates it again
 * when that did not move the job.
 */
export const verify: StageHandler = async (context, job) => {
  const { store } = context;
  const snapshot = await cleanWorktree(context, job);
  for (;;) {
    const { next } = await decide(context, job, snapshot);
    if (next.kind === 'FINAL_REVIEW') {
      const current = store.jobs.get(job.id) ?? job;
      const last = store.reports.reviewsByJob(job.id).at(-1);
      // A final review that is waiting for a higher limit is not paid for again.
      const known = last?.kind === 'FINAL' && last.effectiveVerdict === 'CHANGES_REQUIRED';
      const stop = known ? null : stopBeforeFinalReview(current);
      if (stop) throw new StageStop(stop.reason, stop.detail);
      if (await review(context, current, 'FINAL', snapshot)) continue;
      return;
    }
    inRun(context, { stage: 'FINAL_VERIFICATION' }, (current) => {
      const step = (): MachineEvent => {
        switch (next.kind) {
          case 'PASS':
            return { type: 'GATE_PASSED', pass: next.pass };
          case 'STALE':
            return { type: 'REFS_MOVED' };
          case 'WAIT_FOR_ANSWERS':
            return {
              type: 'QUESTION_RAISED',
              questionIds: openBlocking(store.questions.listByJob(job.id)).map((q) => q.id),
            };
          case 'WAIVER': {
            const [check] = next.checks;
            if (!check) throw new Error('a waiver is for a check');
            const approvalId = requestApproval(context, current, 'WAIVER', {
              checkName: check.checkName,
              failureSignature: signatureOf(check),
              preExisting: isPreExisting(check, baselineOf(context, job)),
            });
            return { type: 'APPROVAL_REQUIRED', approvalId };
          }
          case 'BLOCK':
            return stopEvent(next.reason, next.detail);
        }
      };
      applyEvent(context, current, step(), { tree: snapshot.tree });
    });
    return;
  }
};
