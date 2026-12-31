import type {
  CheckOutcome,
  JobDetails,
  JobHistory,
  JobSummary,
  RemedyOption,
} from '@reviewloop/contracts';
import { isClosed, isCoarse, type JobRecord, REMEDIES } from '@reviewloop/core';
import type { Store } from '@reviewloop/core/ports';

const hasFailed = (outcome: CheckOutcome): boolean =>
  outcome === 'FAILED' || outcome === 'TIMED_OUT';

const partsOf = (store: Store, job: JobRecord) => ({
  findings: store.findings.listByJob(job.id),
  questions: store.questions.listByJob(job.id),
  approvals: store.approvals.listByJob(job.id).filter((a) => a.status === 'PENDING'),
});

export function summaryOf(store: Store, job: JobRecord, parts = partsOf(store, job)): JobSummary {
  const repository = store.repositories.get(job.repositoryId);
  const config = store.jobConfigs.get(job.configHash);
  if (!repository || !config) throw new Error(`the records of ${job.id} are not complete`);
  return {
    schemaVersion: '1.0',
    id: job.id,
    repositoryId: job.repositoryId,
    repositoryPath: repository.rootPath,
    profile: config.profile,
    state: job.state,
    resumeState: job.resumeState,
    reasonCode: job.reasonCode,
    reasonDetail: job.reasonDetail,
    retryAt: job.retryAt,
    sourceRef: job.sourceRef,
    baseRef: job.baseRef,
    sourceCommit: job.sourceCommit,
    baseCommit: job.baseCommit,
    branch: job.branch,
    iteration: job.iteration,
    maxIterations: job.limits['maxIterations'] ?? 1,
    openFindings: parts.findings.filter((f) => !isClosed(f.status)).length,
    openQuestions: parts.questions.filter((q) => q.status === 'OPEN').length,
    pendingApprovals: parts.approvals.length,
    supersedesJobId: job.supersedesJobId,
    version: job.version,
    lastSeq: store.events.lastSeq(job.id),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt,
  };
}

function remediesOf({ state, reasonCode, limits }: JobRecord): RemedyOption[] {
  if (state !== 'BLOCKED' || reasonCode === null) return [];
  const rule = REMEDIES[reasonCode];
  if ('raise' in rule) {
    const limit = { name: rule.raise, value: limits[rule.raise] ?? 0 };
    return [{ kind: 'RAISE_LIMIT', needsGuidance: false, limit }];
  }
  return rule.kinds.flatMap((kind) =>
    // A job keeps its models. That takes a new one.
    kind === 'CHANGE_MODEL'
      ? []
      : [{ kind, needsGuidance: kind === 'RETRY' && rule.needsGuidance === true, limit: null }],
  );
}

/** Everything a user wants to know about a job, from what is stored. */
export function detailsOf(store: Store, job: JobRecord): JobDetails {
  const parts = partsOf(store, job);
  const run = store.validations
    .runsByJob(job.id)
    .findLast((r) => r.kind !== 'SETUP' && r.finishedAt !== null);
  return {
    ...summaryOf(store, job, parts),
    worktreePath: job.worktreePath,
    resultCommit: store.checkpoints.listByJob(job.id).at(-1)?.commitSha ?? null,
    findings: parts.findings.map((f) => ({
      id: `F${f.number}`,
      status: f.status,
      severity: f.severity,
      blocking: f.blocking,
      title: f.title,
      description: f.body.description,
      evidence: f.body.evidence,
      recommendation: f.body.recommendation,
      file: f.file,
      line: f.startLine,
    })),
    checks: (run?.results ?? []).map((check) => ({
      name: check.checkName,
      required: check.required,
      outcome: check.outcome,
      // A baseline is what later results are compared with.
      preExisting: check.preExisting || (run?.kind === 'BASELINE' && hasFailed(check.outcome)),
      comparison: hasFailed(check.outcome) ? (isCoarse(check) ? 'coarse' : 'precise') : null,
      logSha256: check.logSha256,
    })),
    approvals: parts.approvals.map(({ id, kind, subject, subjectHash }) => ({
      id,
      kind,
      subject,
      subjectHash,
    })),
    questions: parts.questions.map(({ id, status, question, answer }) => ({
      ...question,
      id,
      status,
      answer: answer && { choiceId: answer.choiceId, text: answer.text },
    })),
    remedies: remediesOf(job),
  };
}

export function historyOf(store: Store, job: JobRecord): JobHistory {
  const iterations = new Map(store.iterations.listByJob(job.id).map((i) => [i.id, i.number]));
  const runs = store.validations.runsByJob(job.id);
  return {
    attempts: store.attempts.listByJob(job.id).map((a) => ({
      id: a.id,
      stage: a.stage,
      status: a.status,
      iteration: a.iterationId === null ? null : (iterations.get(a.iterationId) ?? null),
      model: a.servedModel ?? a.requestedModel,
      error: a.errorDetail ?? a.errorCode,
      startedAt: a.createdAt,
      finishedAt: a.finishedAt,
      logs: [
        ...(a.transcriptSha256 === null
          ? []
          : [{ name: 'transcript', sha256: a.transcriptSha256 }]),
        ...runs
          .filter((run) => run.attemptId === a.id)
          .flatMap((run) => run.results)
          .flatMap(({ checkName: name, logSha256 }) =>
            logSha256 === null ? [] : [{ name, sha256: logSha256 }],
          ),
      ],
    })),
  };
}
