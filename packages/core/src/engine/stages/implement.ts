import { agentOutputSchemas, ImplementationReport } from '@reviewloop/contracts';
import { applyImplementation, applyInfeasible } from '../../findings/index.js';
import { stopBeforeCheckpoint } from '../../convergence.js';
import type { MachineEvent } from '../../machine/index.js';
import type { ImplementationRecord, JobRecord, Snapshot } from '../../ports/index.js';
import { matchesGlob } from '../../risk.js';
import { hasBlockingQuestion, implementationProblems } from '../../rules/index.js';
import { runAgent } from '../agent-stage.js';
import { isGranted, isRefused, requestApproval } from '../approvals.js';
import { applyEvent, type ChangeOptions, inRun, stopEvent } from '../commit.js';
import {
  answersSection,
  checksSection,
  conventionsSections,
  findingsSection,
  reportSection,
  trustedContext,
} from '../context.js';
import { loadFindings, saveFindingChanges } from '../findings.js';
import { answeredTopics, askQuestions, infeasiblePlanQuestion } from '../questions.js';
import type { RunContext, StageHandler } from '../types.js';
import { cleanWorktree, expectedCommit, saveAndDiscard, worktreeOf } from '../worktree.js';
import { latestRun } from './checks.js';

const STAGE = 'IMPLEMENTING';
type EndedAttempt = NonNullable<ChangeOptions['attempt']>;

/**
 * The report behind a checkpoint that was committed, but not recorded because the engine stopped
 * or was waiting for approval. The agent need not run again.
 */
function reportOfCheckpoint(
  context: RunContext,
  job: JobRecord,
  { parent, attemptId, tree, headTree }: Snapshot,
): ImplementationRecord | undefined {
  if (parent !== expectedCommit(context, job) || tree !== headTree) return undefined;
  return context.store.reports
    .implementationsByJob(job.id)
    .find((report) => report.attemptId === attemptId);
}

/** Records a checkpoint and what it means for the findings, if it stays within the plan. */
async function capture(
  context: RunContext,
  job: JobRecord,
  implementation: ImplementationRecord,
  { head, parent, tree }: Snapshot,
  attempt?: EndedAttempt,
): Promise<void> {
  const { store, workspace, config, clock, ids } = context;
  if (parent === null) throw new Error('a checkpoint has a parent');
  const plan = store.reports.plansByJob(job.id).find((p) => p.id === implementation.planId)?.plan;
  if (!plan) throw new Error('the plan of the implementation is missing');
  const planned = new Set(plan.targets.flatMap((t) => t.changes.map((c) => c.path)));
  const outside = (await workspace.changes(worktreeOf(job), parent, head))
    .filter(({ path }) => !planned.has(path))
    .filter(({ path, kind }) => kind !== 'added' || !matchesGlob(path, config.testGlobs))
    .map(({ path }) => path);
  const subject = { commit: head, paths: outside };
  const end = attempt && { attempt };

  inRun(context, { stage: STAGE, attemptId: attempt?.id }, (current) => {
    if (outside.length > 0 && !isGranted(context, job, 'SCOPE', subject)) {
      const approvalId = requestApproval(context, job, 'SCOPE', subject);
      applyEvent(context, current, { type: 'APPROVAL_REQUIRED', approvalId }, end);
      return;
    }
    if (!attempt) {
      store.events.append({
        jobId: job.id,
        type: 'CHECKPOINT_ADOPTED',
        attemptId: implementation.attemptId,
        payload: { commit: head },
        at: clock.now(),
      });
    }
    const checkpointId = ids.next('checkpoint');
    const { attemptId, report } = implementation;
    store.checkpoints.insert({
      id: checkpointId,
      jobId: job.id,
      attemptId,
      commitSha: head,
      parentSha: parent,
      tree,
      createdAt: clock.now(),
    });
    const findings = loadFindings(context, job.id);
    saveFindingChanges(context, job.id, applyImplementation(report, findings, true), {
      attemptId,
      checkpointId,
    });
    askQuestions(context, job.id, attemptId, report.questions, findings);
    applyEvent(context, current, { type: 'CHANGES_CAPTURED', unapprovedPaths: 0 }, end);
  });
}

/** What an earlier try changed and the user did not want. */
function refusedSection({ store }: RunContext, job: JobRecord) {
  const refused = store.approvals
    .listByJob(job.id)
    .filter((a) => a.kind === 'SCOPE' && a.status === 'DENIED')
    .flatMap((a) => a.subject['paths'] as string[]);
  return refused.length === 0
    ? []
    : [reportSection('Files outside the plan that the user refused to have changed', refused)];
}

export const implement: StageHandler = async (context, job) => {
  const { store, workspace, config, clock, ids } = context;
  const path = worktreeOf(job);
  const found = await workspace.snapshot(path);
  const earlier = reportOfCheckpoint(context, job, found);
  if (earlier && isRefused(context, job, found.head)) {
    const why = 'the user did not allow a change outside the plan';
    await saveAndDiscard(context, job, why, expectedCommit(context, job));
  } else if (earlier) {
    await capture(context, job, earlier, found);
    return;
  }

  const before = await cleanWorktree(context, job);
  const plan = store.reports.plansByJob(job.id).at(-1);
  if (!plan) throw new Error('there is no plan to carry out');
  const findings = loadFindings(context, job.id);
  const questions = store.questions.listByJob(job.id);
  const { attemptId, report, servedModel } = await runAgent(context, {
    stage: STAGE,
    role: 'implementation',
    worktree: path,
    before,
    access: 'workspace-write',
    timeoutMs: config.timeouts.implementation,
    context: trustedContext(context, job, 'implementation', before),
    untrusted: [
      ...(await conventionsSections(context, job)),
      reportSection('The plan', plan.plan),
      ...findingsSection(
        context,
        job,
        'Findings that the plan fixes',
        findings.filter((f) => f.record.status === 'IN_PROGRESS'),
      ),
      ...checksSection(context, latestRun(context, job, before.tree)),
      ...answersSection(questions),
      ...refusedSection(context, job),
    ],
    schema: ImplementationReport,
    jsonSchema: agentOutputSchemas.implementation,
    check: (value) => {
      const problems = implementationProblems(value, {
        findings,
        answeredTopics: answeredTopics(questions),
      });
      return Promise.resolve(problems.length > 0 ? { problems } : { value: null });
    },
  });
  const attempt: EndedAttempt = { id: attemptId, result: { status: 'SUCCEEDED', servedModel } };
  const changed = await workspace.changes(path, before.head, null);
  const { tree } = await workspace.snapshot(path);
  const implementation: ImplementationRecord = {
    id: ids.next('report'),
    attemptId,
    planId: plan.id,
    report,
    actualPaths: changed.map((c) => c.path),
    createdAt: clock.now(),
  };

  const ended = inRun(context, { stage: STAGE, attemptId }, (current) => {
    const infeasibleBefore = store.reports
      .implementationsByJob(job.id)
      .filter((r) => r.report.outcome === 'INFEASIBLE')
      .filter((r) => {
        const iterationId = store.attempts.get(r.attemptId)?.iterationId;
        return iterationId === store.attempts.get(attemptId)?.iterationId;
      });
    // Before the commit, so that a checkpoint found after a crash always has its report.
    store.reports.insertImplementation(implementation);
    const end = (event: MachineEvent): true => {
      applyEvent(context, current, event, { attempt });
      return true;
    };
    const ask = (more: Parameters<typeof askQuestions>[3] = []): string[] =>
      askQuestions(context, job.id, attemptId, [...report.questions, ...more], findings);

    if (hasBlockingQuestion(report.questions)) {
      return end({ type: 'QUESTION_RAISED', questionIds: ask() });
    }
    if (report.outcome === 'INFEASIBLE') {
      if (infeasibleBefore.length === 0) {
        ask();
        saveFindingChanges(context, job.id, applyInfeasible(findings), { attemptId });
        return end({ type: 'PLAN_INFEASIBLE', earlierInIteration: 0 });
      }
      const reasons = [...infeasibleBefore, implementation].flatMap((r) => r.report.deviations);
      const question = infeasiblePlanQuestion(job.iteration, reasons.join('\n\n'));
      return end({ type: 'QUESTION_RAISED', questionIds: ask([question]) });
    }
    if (changed.length === 0) {
      ask();
      saveFindingChanges(context, job.id, applyImplementation(report, findings, false), {
        attemptId,
      });
      return end({ type: 'CHANGES_CAPTURED', unapprovedPaths: 0 });
    }
    // Before the commit, so that the next try only has to discard files.
    const stop = stopBeforeCheckpoint(
      {
        files: changed.length,
        lines: changed.reduce((sum, c) => sum + (c.lines ?? 0), 0),
        tree,
      },
      [
        ...store.iterations.listByJob(job.id).map((i) => i.startTree),
        ...store.checkpoints.listByJob(job.id).map((c) => c.tree),
      ],
      config.limits,
    );
    return stop ? end(stopEvent(stop.reason, stop.detail)) : false;
  });
  if (ended) return;

  const refs = report.addressed.map((a) => a.findingId).join(', ');
  await workspace.checkpoint(path, {
    jobId: job.id,
    attemptId,
    message: `Iteration ${job.iteration}${refs === '' ? '' : `: address ${refs}`}`,
  });
  await capture(context, job, implementation, await workspace.snapshot(path), attempt);
};
