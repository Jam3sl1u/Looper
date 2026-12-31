import type { Client } from '@reviewloop/api-client';
import { type JobDetails, WORK_STATES } from '@reviewloop/contracts';
import type { CommandContext } from '../context.js';
import { plain, toJson } from '../text.js';
import { exitCodeOf, formatJob } from './job.js';

const WORKING: ReadonlySet<string> = new Set(['QUEUED', ...WORK_STATES]);
export const isWorking = ({ state }: Pick<JobDetails, 'state'>): boolean => WORKING.has(state);

/** Shows the progress of a job until it needs the user or has ended, and then how it stands. */
export async function follow(
  client: Client,
  jobId: string,
  { signal, stdout, stderr }: CommandContext,
  { json, onEvent }: { readonly json: boolean; readonly onEvent?: (event: unknown) => void },
): Promise<number> {
  let job = await client.get(jobId);
  const show = (): number => {
    stdout(json ? toJson(job) : formatJob(job));
    return exitCodeOf(job);
  };
  if (!isWorking(job)) return show();
  // A daemon that is gone for good is an error, one that starts again is not.
  const events = client.follow({ jobId, after: job.lastSeq }, signal, () => client.get(jobId));
  for await (const event of events) {
    if (event) onEvent?.(event);
    const { from, to } = event?.payload ?? {};
    if (event && (typeof to !== 'string' || to === from)) continue;
    if (typeof to === 'string') stderr(`${plain(to)}\n`);
    job = await client.get(jobId);
    if (!isWorking(job)) return show();
  }
  stderr(`The review goes on in the background. Stop it: reviewloop jobs pause ${job.id}\n`);
  job = await client.get(jobId);
  return show();
}
