import {
  isWorking,
  approvalName,
  approvalText,
  nameOf,
  NEEDS_USER,
  shortRef,
  titleOf,
} from '@reviewloop/api-client';
import type {
  ChangedFiles,
  CheckOutcome,
  FindingStatus,
  JobDetails,
  JobState,
  JobSummary,
} from '@reviewloop/contracts';

/** What a click on an entry opens. */
export type Target =
  | { readonly kind: 'question' | 'approval' | 'finding' | 'code'; readonly id: string }
  | { readonly kind: 'log'; readonly sha256: string; readonly name: string }
  | { readonly kind: 'diff'; readonly from: string; readonly to: string; readonly path: string };

/** An entry of the tree. All of it is shown as plain text. */
export interface Entry {
  readonly key: string;
  readonly jobId: string;
  readonly label: string;
  readonly description?: string;
  readonly tooltip?: string;
  /** Name of an icon of VS Code. */
  readonly icon?: string;
  /** Decides which commands the menu has. */
  readonly menu?: string;
  readonly target?: Target;
  readonly children?: readonly Entry[];
}

const ICONS: Partial<Record<JobState, string>> = {
  AWAITING_HUMAN_INPUT: 'question',
  AWAITING_APPROVAL: 'shield',
  BLOCKED: 'warning',
  READY_TO_MERGE: 'pass',
  COMPLETED: 'pass-filled',
  STALE: 'history',
  FAILED: 'error',
  PAUSED: 'debug-pause',
  RATE_LIMITED: 'watch',
  CANCELLED: 'circle-slash',
};

function menuOf({ state, finishedAt }: JobSummary): string {
  if (finishedAt !== null) return 'job.ended';
  if (isWorking(state)) return 'job.working';
  if (state === 'READY_TO_MERGE') return 'job.ready';
  return ['PAUSED', 'BLOCKED', 'RATE_LIMITED'].includes(state) ? 'job.stopped' : 'job.waiting';
}

export function jobEntry(job: JobSummary): Entry {
  const { state, iteration, maxIterations, reasonDetail, openFindings } = job;
  const round = iteration > 0 && isWorking(state) ? `, round ${iteration} of ${maxIterations}` : '';
  return {
    key: job.id,
    jobId: job.id,
    label: titleOf(job),
    description: `${nameOf(state)}${round}`,
    tooltip: [
      `${shortRef(job.sourceRef)} against ${shortRef(job.baseRef)} in ${job.repositoryPath}`,
      nameOf(state),
      ...(reasonDetail === null ? [] : [reasonDetail]),
      `${openFindings} open finding(s)`,
      job.id,
    ].join('\n'),
    icon: isWorking(state) ? 'sync~spin' : (ICONS[state] ?? 'circle-outline'),
    menu: menuOf(job),
  };
}

const CLOSED: ReadonlySet<FindingStatus> = new Set(['VERIFIED', 'REJECTED']);
const FAILED: ReadonlySet<CheckOutcome> = new Set(['FAILED', 'TIMED_OUT', 'ERROR']);

/** What is inside of a job. */
export function partsOf(job: JobDetails, changed: ChangedFiles | null): Entry[] {
  const { id: jobId } = job;
  const group = (key: string, label: string, children: readonly Entry[]): Entry[] =>
    children.length === 0
      ? []
      : [{ key: `${jobId}/${key}`, jobId, label, description: `${children.length}`, children }];
  return [
    ...(job.reasonDetail === null
      ? []
      : [
          {
            key: `${jobId}/reason`,
            jobId,
            label: job.reasonDetail,
            tooltip: job.reasonDetail,
            icon: 'info',
          },
        ]),
    ...job.questions
      .filter(({ status }) => status === 'OPEN')
      .map(({ id, question }) => ({
        key: `${jobId}/${id}`,
        jobId,
        label: question,
        tooltip: question,
        icon: 'question',
        target: { kind: 'question', id } as const,
      })),
    ...job.approvals.map((approval) => ({
      key: `${jobId}/${approval.id}`,
      jobId,
      label: approvalName(approval),
      tooltip: approvalText(approval),
      icon: 'shield',
      target: { kind: 'approval', id: approval.id } as const,
    })),
    ...group(
      'findings',
      'Findings',
      job.findings.map(({ id, title, severity, status, file, line }) => ({
        key: `${jobId}/${id}`,
        jobId,
        label: `${id} ${title}`,
        description: `${severity.toLowerCase()}, ${status.toLowerCase().replaceAll('_', ' ')}`,
        tooltip: `${title}\n${file === null ? '' : `${file}${line === null ? '' : `:${line}`}`}`,
        icon: CLOSED.has(status) ? 'pass' : 'issues',
        menu: file === null ? 'finding' : 'finding.code',
        target: { kind: 'finding', id } as const,
      })),
    ),
    ...group(
      'checks',
      'Checks',
      job.checks.map(({ name, outcome, required, preExisting, logSha256 }) => ({
        key: `${jobId}/check/${name}`,
        jobId,
        label: name,
        description: [
          outcome.toLowerCase().replaceAll('_', ' '),
          ...(required ? [] : ['optional']),
          ...(preExisting ? ['failed before the review too'] : []),
        ].join(', '),
        icon: FAILED.has(outcome) ? 'error' : 'pass',
        ...(logSha256 !== null && {
          target: { kind: 'log', sha256: logSha256, name } as const,
        }),
      })),
    ),
    ...group(
      'files',
      'Changed files',
      (changed?.items ?? []).map(({ path, kind, lines }) => ({
        key: `${jobId}/file/${path}`,
        jobId,
        label: path,
        description: lines === null ? kind : `${kind}, ${lines} line(s)`,
        icon: 'diff',
        target: { kind: 'diff', from: changed?.from ?? '', to: changed?.to ?? '', path } as const,
      })),
    ),
  ];
}

export function findingText(job: JobDetails, id: string): string | null {
  const finding = job.findings.find((f) => f.id === id);
  if (!finding) return null;
  const { title, severity, status, file, line } = finding;
  return [
    `${id}  ${title}`,
    `${severity}, ${status}${finding.blocking ? ', blocking' : ''}`,
    ...(file === null ? [] : [`${file}${line === null ? '' : `:${line}`}`]),
    '',
    finding.description,
    '',
    'Evidence',
    finding.evidence,
    '',
    'Recommended',
    finding.recommendation,
    '',
  ].join('\n');
}

export function statusOf(jobs: readonly JobSummary[] | null): { text: string; tooltip: string } {
  if (jobs === null) {
    return { text: '$(debug-disconnect) ReviewLoop', tooltip: 'ReviewLoop is not running' };
  }
  const running = jobs.filter(({ state }) => isWorking(state)).length;
  const waiting = jobs.filter(
    ({ state, finishedAt }) => finishedAt === null && NEEDS_USER.has(state),
  ).length;
  const parts = [
    ...(running > 0 ? [`$(sync~spin) ${running}`] : []),
    ...(waiting > 0 ? [`$(bell-dot) ${waiting}`] : []),
  ];
  return {
    text: ['ReviewLoop', ...parts].join(' '),
    tooltip: `${running} review(s) running, ${waiting} waiting for you`,
  };
}
