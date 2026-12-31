import type {
  ApprovalKind,
  AgentQuestion,
  CheckOutcome,
  FindingStatus,
  JobSummary,
} from '@reviewloop/contracts';
import { isClosed, isCoarse, type JobRecord } from '@reviewloop/core';
import type { Store } from '@reviewloop/core/ports';

export interface JobReport extends JobSummary {
  readonly worktreePath: string | null;
  readonly findings: readonly {
    readonly id: string;
    readonly status: FindingStatus;
    readonly severity: string;
    readonly blocking: boolean;
    readonly title: string;
    readonly file: string | null;
    readonly line: number | null;
  }[];
  /** Results on the newest content that was checked. */
  readonly checks: readonly {
    readonly name: string;
    readonly required: boolean;
    readonly outcome: CheckOutcome;
    /** It failed in the same way before the review. */
    readonly preExisting: boolean;
    /** For a failure: its output did not name tests, so a new failure could look like the old one. */
    readonly comparison: 'precise' | 'coarse' | null;
  }[];
  /** What the user has to allow before the job goes on. */
  readonly approvals: readonly {
    readonly id: string;
    readonly kind: ApprovalKind;
    /** What exactly, and the hash that a decision must repeat. */
    readonly subject: Readonly<Record<string, unknown>>;
    readonly subjectHash: string;
  }[];
  readonly questions: readonly ({ readonly id: string } & Pick<
    AgentQuestion,
    | 'question'
    | 'context'
    | 'whyItMatters'
    | 'paths'
    | 'choices'
    | 'recommendedChoiceId'
    | 'blocking'
  >)[];
}

const hasFailed = (outcome: CheckOutcome): boolean =>
  outcome === 'FAILED' || outcome === 'TIMED_OUT';

/** What a user wants to know about a job, from what is stored. */
export function reportOn(store: Store, job: JobRecord): JobReport {
  const repository = store.repositories.get(job.repositoryId);
  const config = store.jobConfigs.get(job.configHash);
  if (!repository || !config) throw new Error(`the records of ${job.id} are not complete`);
  const findings = store.findings.listByJob(job.id);
  const questions = store.questions.listByJob(job.id).filter((q) => q.status === 'OPEN');
  const approvals = store.approvals.listByJob(job.id).filter((a) => a.status === 'PENDING');
  const run = store.validations
    .runsByJob(job.id)
    .findLast((r) => r.kind !== 'SETUP' && r.finishedAt !== null);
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
    openFindings: findings.filter((f) => !isClosed(f.status)).length,
    openQuestions: questions.length,
    pendingApprovals: approvals.length,
    supersedesJobId: job.supersedesJobId,
    version: job.version,
    lastSeq: store.events.lastSeq(job.id),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt,
    worktreePath: job.worktreePath,
    findings: findings.map((f) => ({
      id: `F${f.number}`,
      status: f.status,
      severity: f.severity,
      blocking: f.blocking,
      title: f.title,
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
    })),
    approvals: approvals.map(({ id, kind, subject, subjectHash }) => ({
      id,
      kind,
      subject,
      subjectHash,
    })),
    questions: questions.map(({ id, question: q }) => ({
      id,
      question: q.question,
      context: q.context,
      whyItMatters: q.whyItMatters,
      paths: q.paths,
      choices: q.choices,
      recommendedChoiceId: q.recommendedChoiceId,
      blocking: q.blocking,
    })),
  };
}
