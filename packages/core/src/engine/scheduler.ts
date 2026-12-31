import type { JobState } from '@reviewloop/contracts';
import { WORK_STATES } from '@reviewloop/contracts';
import type { JobRecord } from '../ports/index.js';
import { applyEvent } from './commit.js';
import { refresh } from './freshness.js';
import { settleApplies } from './results.js';
import { acquireLeases, runJob, type StopReason } from './runner.js';
import type { EngineDeps, StageHandlers } from './types.js';

/** How often to look again for a job whose lease someone else holds. */
export const POLL_MS = 5000;
/** How often to look whether the branches of a job moved. */
export const REFRESH_MS = 60_000;
const MAX_WAITING_JOBS = 1000;
/** Newest first. An old result is checked again before it is used. */
const MAX_REFRESHED_JOBS = 50;
const RUNNABLE: readonly JobState[] = ['QUEUED', ...WORK_STATES];

export interface RunOptions {
  /** Return when every job waits for the user or has ended, instead of waiting for new jobs. */
  readonly untilIdle?: boolean;
  /** Work on this job only. Others stay as they are. */
  readonly jobId?: string;
}

export interface Scheduler {
  /** Look for work now. Call after every change made from outside a run. */
  wake(): void;
  /** Stops the run of a job, if there is one. */
  stop(jobId: string): void;
  run(signal: AbortSignal, options?: RunOptions): Promise<void>;
}

/** Started work comes before queued work, and older jobs before newer ones. */
function byPriority(a: JobRecord, b: JobRecord): number {
  const queued = Number(a.state === 'QUEUED') - Number(b.state === 'QUEUED');
  return queued || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
}

export function createScheduler(deps: EngineDeps, handlers: StageHandlers): Scheduler {
  const running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const failures: Error[] = [];
  let active = false;
  let wakeUp = (): void => undefined;

  function launch(job: JobRecord): boolean {
    const leases = acquireLeases(deps, job);
    if (!leases) return false;
    const controller = new AbortController();
    const done = runJob(deps, handlers, job.id, leases, controller)
      .catch((error: unknown) => {
        failures.push(error instanceof Error ? error : new Error(String(error)));
      })
      .finally(() => {
        running.delete(job.id);
        wakeUp();
      });
    running.set(job.id, { controller, done });
    return true;
  }

  /** Starts what can start. Returns whether a job is left that could run later. */
  function startJobs(only: string | undefined): boolean {
    const jobs = deps.store.jobs
      .list({ states: RUNNABLE, limit: MAX_WAITING_JOBS })
      .filter((job) => !running.has(job.id) && (only === undefined || job.id === only))
      .sort(byPriority);
    let left = false;
    for (const job of jobs) {
      if (running.size >= deps.maxConcurrentJobs || !launch(job)) left = true;
    }
    return left;
  }

  /** A limit that is over lets its jobs go on. */
  function resumeLimited(only: string | undefined): void {
    const { store, clock } = deps;
    store.tx(() => {
      for (const job of store.jobs.list({ states: ['RATE_LIMITED'], limit: MAX_WAITING_JOBS })) {
        if (job.retryAt === null || job.retryAt > clock.now()) continue;
        if (only === undefined || job.id === only) applyEvent(deps, job, { type: 'RESET_REACHED' });
      }
    });
  }

  async function refreshJobs(only: string | undefined): Promise<void> {
    const jobs = deps.store.jobs.list({
      states: ['READY_TO_MERGE', 'STALE', ...WORK_STATES],
      limit: MAX_REFRESHED_JOBS,
    });
    for (const job of jobs) {
      if (only !== undefined && job.id !== only) continue;
      // A repository may be gone, or on a disk that is not there. The job is not touched then.
      await refresh(deps, job).catch(() => undefined);
    }
  }

  return {
    wake: () => {
      wakeUp();
    },
    stop(jobId) {
      running.get(jobId)?.controller.abort('command' satisfies StopReason);
    },
    async run(signal, { untilIdle = false, jobId } = {}) {
      if (active) throw new Error('the engine already runs');
      active = true;
      failures.length = 0;
      let refreshAt = -Infinity;
      try {
        await settleApplies(deps);
        while (!signal.aborted && failures.length === 0) {
          if (deps.clock.now() >= refreshAt) {
            await refreshJobs(jobId);
            refreshAt = deps.clock.now() + REFRESH_MS;
          }
          const pause = new AbortController();
          wakeUp = () => {
            pause.abort();
          };
          resumeLimited(jobId);
          const left = startJobs(jobId);
          if (untilIdle && running.size === 0 && !left) break;
          await deps.clock
            .sleep(POLL_MS, AbortSignal.any([signal, pause.signal]))
            .catch(() => undefined);
        }
      } finally {
        wakeUp = () => undefined;
        const runs = [...running.values()];
        for (const { controller } of runs) controller.abort('shutdown' satisfies StopReason);
        await Promise.all(runs.map((run) => run.done));
        active = false;
      }
      if (failures[0]) throw failures[0];
    },
  };
}
