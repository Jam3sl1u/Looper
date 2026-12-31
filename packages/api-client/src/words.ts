import {
  type JobApproval,
  type JobState,
  type JobSummary,
  type RemedyOption,
  WORK_STATES,
} from '@reviewloop/contracts';

// How the clients call things, so that all of them say the same.

const WORKING: ReadonlySet<string> = new Set(['QUEUED', ...WORK_STATES]);
export const isWorking = (state: JobState): boolean => WORKING.has(state);

const NAMES: Partial<Record<JobState, string>> = {
  AWAITING_HUMAN_INPUT: 'has a question for you',
  AWAITING_APPROVAL: 'needs your approval',
  BLOCKED: 'needs your help',
  READY_TO_MERGE: 'ready',
  STALE: 'out of date, because a branch moved',
  FAILED: 'failed',
};
/** `INITIAL_REVIEW` becomes `initial review`. */
export const nameOf = (state: JobState): string =>
  NAMES[state] ?? state.toLowerCase().replaceAll('_', ' ');

/** `refs/heads/main` becomes `main`. */
export const shortRef = (ref: string): string => ref.replace(/^refs\/(heads|remotes|tags)\//, '');
export const titleOf = (job: JobSummary): string =>
  `${shortRef(job.sourceRef)} (${job.repositoryPath.split('/').at(-1) ?? ''})`;

const APPROVALS: Readonly<Record<JobApproval['kind'], string>> = {
  COMMAND: 'Run a new command',
  SCOPE: 'Change more files than planned',
  WAIVER: 'Accept that a required check fails',
  NETWORK: 'Let a command use the network',
  WEAKER_SANDBOX: 'Run with a weaker sandbox',
  PAID_OVERAGE: 'Pay beyond your plan',
};
export const approvalName = ({ kind }: JobApproval): string => APPROVALS[kind];
export const approvalText = ({ subject }: JobApproval): string =>
  Object.entries(subject)
    .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join('\n');

export const NEEDS_USER: ReadonlySet<JobState> = new Set([
  'AWAITING_HUMAN_INPUT',
  'AWAITING_APPROVAL',
  'BLOCKED',
  'READY_TO_MERGE',
  'STALE',
  'FAILED',
]);

/** Text of a notification, if the user should know that the job got into this state. */
export const newsOf = (before: JobSummary | undefined, job: JobSummary): string | null =>
  before !== undefined && before.state !== job.state && NEEDS_USER.has(job.state)
    ? `The review of ${titleOf(job)} ${['READY_TO_MERGE', 'STALE'].includes(job.state) ? 'is ' : ''}${nameOf(job.state)}.`
    : null;

/** The unit in which people enter a limit. */
export const unitOf = ({ name }: NonNullable<RemedyOption['limit']>): number =>
  name === 'jobActiveTime' ? 60_000 : 1;

export function remedyName({ kind, needsGuidance, limit }: RemedyOption): string {
  if (limit) {
    const unit = unitOf(limit);
    return `Allow more than ${limit.value / unit}${unit === 1 ? '' : ' minutes'}`;
  }
  if (kind === 'ALLOW_OVERAGE') return 'Pay beyond your plan';
  if (kind === 'DISCARD_PARTIAL_WORK') return 'Give up what is in the worktree (a copy is kept)';
  return needsGuidance ? 'Try again with advice' : 'The problem is solved, try again';
}
