import { type JobState, Stage } from '@reviewloop/contracts';
import { type Lease, parseJobConfig, StorageError } from '../ports/index.js';
import { stopBeforeStage } from '../convergence.js';
import { stopOnError } from './attempts.js';
import { applyEvent } from './commit.js';
import {
  type EngineDeps,
  type RunContext,
  type StageHandlers,
  StageStop,
  Superseded,
} from './types.js';

export const LEASE_MS = 60_000;
export const RENEW_MS = 20_000;

/** Why a run was told to stop. */
export type StopReason = 'command' | 'shutdown' | 'lease lost';

export const isWork = (state: JobState): state is Stage => Stage.safeParse(state).success;

/** Takes both leases of a job, or none. */
export function acquireLeases(
  { store, clock, engineId }: EngineDeps,
  job: { readonly id: string; readonly repositoryId: string },
): Lease[] | undefined {
  return store.tx(() => {
    const leases: Lease[] = [];
    for (const resource of [`repository:${job.repositoryId}`, `job:${job.id}`]) {
      const lease = store.leases.acquire({
        resource,
        holder: engineId,
        jobId: job.id,
        now: clock.now(),
        ttlMs: LEASE_MS,
      });
      if (!lease) {
        leases.forEach((held) => {
          store.leases.release(held);
        });
        return undefined;
      }
      leases.push(lease);
    }
    return leases;
  });
}

/** Whoever ran this job before is gone, because we hold its lease now. */
function interruptLeftover({ store, clock }: EngineDeps, jobId: `job_${string}`): void {
  store.tx(() => {
    const attempt = store.attempts.active(jobId);
    if (!attempt) return;
    store.attempts.finish(attempt.id, { status: 'INTERRUPTED' }, clock.now());
    store.events.append({
      jobId,
      type: 'ATTEMPT_INTERRUPTED',
      attemptId: attempt.id,
      payload: { stage: attempt.stage },
      at: clock.now(),
    });
  });
}

/**
 * Works on one job until it waits for something, ends or is stopped. The stage to run always comes
 * from the stored state, so it makes no difference whether the job continues or starts again.
 */
export async function runJob(
  deps: EngineDeps,
  handlers: StageHandlers,
  jobId: `job_${string}`,
  acquired: readonly Lease[],
  controller: AbortController,
): Promise<void> {
  const { store, clock } = deps;
  let leases = acquired;
  const finished = new AbortController();
  const stop = (reason: StopReason): void => {
    controller.abort(reason);
  };

  const heartbeat = async (): Promise<void> => {
    for (;;) {
      try {
        await clock.sleep(RENEW_MS, finished.signal);
      } catch {
        return; // The run is over.
      }
      try {
        leases = store.tx(() =>
          leases.map((lease) => store.leases.renew(lease, clock.now(), LEASE_MS)),
        );
      } catch {
        stop('lease lost');
        return;
      }
    }
  };
  const beating = heartbeat();

  try {
    interruptLeftover(deps, jobId);
    let job = store.jobs.get(jobId);
    if (!job) throw new StorageError('NOT_FOUND', `no job ${jobId}`);
    const config = store.jobConfigs.get(job.configHash);
    if (!config) throw new StorageError('NOT_FOUND', `no configuration of ${jobId}`);
    const frozen = parseJobConfig(config.json);
    const context: RunContext = {
      ...deps,
      jobId,
      config: frozen.config,
      promptHashes: frozen.prompts,
      leases: () => leases,
      signal: controller.signal,
    };
    if (job.state === 'QUEUED') {
      const claimed = job;
      job = store.tx(() => applyEvent(deps, claimed, { type: 'JOB_CLAIMED' }));
    }
    let failures = 0;
    while (isWork(job.state) && !controller.signal.aborted) {
      const stage = job.state;
      const current = job;
      const delay = await stopOnError(context, stage, failures, async () => {
        const handler = handlers[stage];
        if (!handler) throw new Error(`no handler for ${stage}`);
        const stop = stopBeforeStage(current, store.attempts.listByJob(jobId));
        if (stop) throw new StageStop(stop.reason, stop.detail);
        await handler(context, current);
      });
      if (delay !== null) {
        failures += 1;
        await clock.sleep(delay, controller.signal);
        continue;
      }
      failures = 0;
      const next = store.jobs.get(jobId);
      if (!next || next.version === current.version) throw new Error(`${stage} changed nothing`);
      job = next;
    }
  } catch (error) {
    // After a stop, whatever the stage reports is only a consequence of it.
    const lostLease = error instanceof StorageError && error.code === 'LEASE_LOST';
    if (!controller.signal.aborted && !(error instanceof Superseded) && !lostLease) throw error;
  } finally {
    finished.abort();
    await beating;
  }
  // An attempt that is still active is marked as interrupted by the next run.
  store.tx(() => {
    leases.forEach((lease) => {
      store.leases.release(lease);
    });
  });
}
