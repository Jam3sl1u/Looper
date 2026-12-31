import { type Client, DaemonUnreachable } from '@reviewloop/api-client';
import type { JobSummary } from '@reviewloop/contracts';

const RETRY_MS = 3000;
const MAX_JOBS = 100;

export interface Jobs {
  /** Newest first. Null while nothing answers. */
  readonly all: () => readonly JobSummary[] | null;
  /** Keeps the jobs up to date until the signal is aborted. */
  readonly run: (signal: AbortSignal) => Promise<void>;
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** The jobs of the daemon in memory. `onChange` gets a job that changed, or nothing for all. */
export function createJobs(
  client: Client,
  onChange: (job?: JobSummary, before?: JobSummary) => void,
): Jobs {
  let known: Map<string, JobSummary> | null = null;
  const isAborted = (signal: AbortSignal): boolean => signal.aborted;

  async function load(): Promise<number> {
    const { items } = await client.list(MAX_JOBS);
    known = new Map(items.map((job) => [job.id, job]));
    onChange();
    return Math.max(0, ...items.map((job) => job.lastSeq));
  }

  async function follow(signal: AbortSignal): Promise<void> {
    const after = await load();
    for await (const event of client.follow({ after }, signal, load)) {
      if (event === null) {
        await load();
        continue;
      }
      const before = known?.get(event.jobId);
      // One request answers for all events up to now.
      if (before && before.lastSeq >= event.seq) continue;
      const job = await client.get(event.jobId);
      known = new Map([
        ...(before ? [] : [[job.id, job] as const]),
        ...(known ?? []),
        [job.id, job],
      ]);
      onChange(job, before);
    }
  }

  return {
    all: () => known && [...known.values()],
    async run(signal) {
      while (!isAborted(signal)) {
        try {
          await follow(signal);
        } catch (error) {
          if (isAborted(signal)) return;
          if (!(error instanceof DaemonUnreachable)) console.error('ReviewLoop:', error);
          if (known !== null) {
            known = null;
            onChange();
          }
          await pause(RETRY_MS, signal);
        }
      }
    },
  };
}
