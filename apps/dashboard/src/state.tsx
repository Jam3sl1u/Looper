import { isWorking, nameOf, NEEDS_USER } from '@reviewloop/api-client';
import type { JobSummary } from '@reviewloop/contracts';
import type { JSX } from 'preact';

export const needsUser = ({ state, finishedAt }: JobSummary): boolean =>
  finishedAt === null && NEEDS_USER.has(state);

const toneOf = (job: JobSummary): string => {
  if (job.state === 'READY_TO_MERGE' || job.state === 'COMPLETED') return 'good';
  if (job.state === 'FAILED') return 'bad';
  if (needsUser(job)) return 'waiting';
  return isWorking(job.state) ? 'working' : 'quiet';
};

export const State = ({ job }: { readonly job: JobSummary }): JSX.Element => (
  <span class={`state ${toneOf(job)}`}>
    {nameOf(job.state)}
    {isWorking(job.state) &&
      job.iteration > 0 &&
      `, round ${job.iteration} of ${job.maxIterations}`}
  </span>
);
