import { agentOutputSchemas, RemediationPlan } from '@reviewloop/contracts';
import { applyPlan, needsPlanning } from '../../findings/index.js';
import { hasBlockingQuestion, planProblems } from '../../rules/index.js';
import { runAgent } from '../agent-stage.js';
import { applyEvent, inRun } from '../commit.js';
import {
  answersSection,
  checksSection,
  conventionsSections,
  diffSection,
  findingsSection,
  reportSection,
  trustedContext,
} from '../context.js';
import { loadFindings, saveFindingChanges } from '../findings.js';
import { answeredTopics, askQuestions } from '../questions.js';
import type { StageHandler } from '../types.js';
import { cleanWorktree, pinsOf, worktreeOf } from '../worktree.js';
import { latestRun } from './checks.js';

export const plan: StageHandler = async (context, job) => {
  const { store, config, clock, ids } = context;
  const before = await cleanWorktree(context, job);
  const findings = loadFindings(context, job.id);
  const given = findings.filter((f) => needsPlanning(f, config.workflow.minimumActionableSeverity));
  const questions = store.questions.listByJob(job.id);
  const topics = answeredTopics(questions);
  const iteration = store.iterations.listByJob(job.id).at(-1);
  if (!iteration) throw new Error('planning needs an iteration');
  const lastPlan = store.reports.plansByJob(job.id).at(-1);
  const lastReport = store.reports.implementationsByJob(job.id).at(-1);

  const { attemptId, report, servedModel } = await runAgent(context, {
    stage: 'PLANNING',
    role: 'planning',
    worktree: worktreeOf(job),
    before,
    access: 'read-only',
    timeoutMs: config.timeouts.planning,
    context: trustedContext(context, job, 'planning', before),
    untrusted: [
      ...(await conventionsSections(context, job)),
      ...findingsSection(context, job, 'Findings to decide on', given),
      ...findingsSection(
        context,
        job,
        'Other findings, for information',
        findings.filter((f) => !given.includes(f)),
      ),
      ...(lastPlan ? [reportSection('The plan before this one', lastPlan.plan)] : []),
      ...(lastReport
        ? [reportSection('The last report of the implementer', lastReport.report)]
        : []),
      ...checksSection(context, latestRun(context, job, before.tree)),
      ...answersSection(questions),
      await diffSection(
        context,
        job,
        'Diff of the whole branch',
        pinsOf(job).mergeBase,
        before.tree,
      ),
    ],
    schema: RemediationPlan,
    jsonSchema: agentOutputSchemas.plan,
    check: (value) => {
      const problems = planProblems(value, { findings, given, answeredTopics: topics });
      return Promise.resolve(problems.length > 0 ? { problems } : { value: null });
    },
  });

  inRun(context, { stage: 'PLANNING', attemptId }, (current) => {
    const conclusive = !hasBlockingQuestion(report.questions);
    store.reports.insertPlan({
      id: ids.next('plan'),
      attemptId,
      iterationId: iteration.id,
      plan: report,
      createdAt: clock.now(),
    });
    saveFindingChanges(context, job.id, applyPlan(report, findings, conclusive), { attemptId });
    const questionIds = askQuestions(context, job.id, attemptId, report.questions, findings);
    applyEvent(
      context,
      current,
      conclusive
        ? { type: 'PLAN_ACCEPTED', targets: report.targets.length, undecidedFindings: 0 }
        : { type: 'QUESTION_RAISED', questionIds },
      { attempt: { id: attemptId, result: { status: 'SUCCEEDED', servedModel } } },
    );
  });
};
