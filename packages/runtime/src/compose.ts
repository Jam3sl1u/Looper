import { createPromptRenderer, resolveAppPaths } from '@reviewloop/config';
import type { EventEnvelope } from '@reviewloop/contracts';
import { createEngine, type EngineDeps, type JobRecord } from '@reviewloop/core';
import { createGit, createGitWorkspace } from '@reviewloop/git';
import { createRedactor, createSandboxRunner, type Environment } from '@reviewloop/security';
import { acquireInstanceLock, openStorage } from '@reviewloop/storage';
import { createCheckRunner } from '@reviewloop/validation';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createLogger } from './logging.js';
import { createProviders } from './providers.js';
import { type JobReport, reportOn } from './report.js';
import { startJob, type StartedJob, type StartRequest } from './start.js';
import { createIdSource, systemClock } from './system.js';

export type RuntimeErrorCode = 'ALREADY_RUNNING' | 'JOB_NOT_FOUND';

export class RuntimeError extends Error {
  override readonly name = 'RuntimeError';

  constructor(
    readonly code: RuntimeErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface RuntimeOptions {
  readonly env: Environment;
  readonly home: string;
  /** Stand-ins for the real providers, for tests. */
  readonly providers?: EngineDeps['providers'];
}

export interface Runtime {
  /** Creates a job. It does not run yet. */
  start(request: StartRequest): Promise<StartedJob>;
  /** Lets a job that was stopped, paused or rate limited go on. It does not run yet. */
  resume(jobId: string): JobReport;
  /**
   * Works on one job until it needs the user or has ended, or until the signal is aborted. Then the
   * job can be resumed.
   */
  run(
    jobId: string,
    signal: AbortSignal,
    onEvent?: (event: EventEnvelope) => void,
  ): Promise<JobReport>;
  report(jobId: string): JobReport;
  close(): Promise<void>;
}

/** How often to look for new events to show. */
const FOLLOW_MS = 200;
const PAGE = 200;

/** The engine with all its real parts, on the data of this user. */
export function openRuntime({ env, home, providers }: RuntimeOptions): Runtime {
  const paths = resolveAppPaths({ platform: process.platform, home, env });
  const { configDir, dataDir, logDir } = paths;
  const lock = acquireInstanceLock(dataDir);
  if (!lock) {
    throw new RuntimeError(
      'ALREADY_RUNNING',
      'ReviewLoop is already running for this user. It works on one review at a time for now.',
    );
  }
  let storage;
  try {
    storage = openStorage({ dataDir, now: systemClock.now });
  } catch (error) {
    lock.release();
    throw error;
  }
  const store = storage;
  const redactor = createRedactor(env);
  const logger = createLogger({ logDir, redactor, now: systemClock.now });
  const sandbox = createSandboxRunner();
  const ids = createIdSource();
  const token = (): string => randomBytes(12).toString('hex');
  const engine = createEngine({
    store,
    workspace: createGitWorkspace({ env, worktreesDir: join(dataDir, 'worktrees') }),
    checks: createCheckRunner({
      env,
      home,
      sandbox,
      redactor,
      stateDir: join(dataDir, 'checks'),
      ownDirs: [dataDir, configDir, logDir],
    }),
    providers: providers ?? createProviders({ env, sandbox, redactor, now: systemClock.now }),
    prompts: createPromptRenderer({ token }),
    redactor,
    clock: systemClock,
    ids,
    engineId: `engine-${process.pid}-${token()}`,
    maxConcurrentJobs: 1,
  });

  const find = (jobId: string): JobRecord => {
    const job = store.jobs.get(jobId);
    if (!job) throw new RuntimeError('JOB_NOT_FOUND', `there is no job ${jobId}`);
    return job;
  };
  const report = (jobId: string): JobReport => reportOn(store, find(jobId));

  return {
    report,
    start: (request) =>
      startJob(
        { git: createGit(env), store, engine, ids, configDir, now: systemClock.now },
        request,
      ),
    resume(jobId) {
      const { state } = find(jobId);
      if (state === 'PAUSED' || state === 'RATE_LIMITED') engine.resume(jobId);
      return report(jobId);
    },
    async run(jobId, signal, onEvent) {
      let seq = store.events.lastSeq(find(jobId).id);
      const follow = (): void => {
        for (;;) {
          const events = store.events.listAfter({ seq, jobId, limit: PAGE });
          for (const event of events) {
            seq = event.seq;
            const { from, to } = event.payload;
            logger.info(`job.${event.type}`, {
              job: jobId,
              attempt: event.attemptId,
              ...(typeof from === 'string' && { from }),
              ...(typeof to === 'string' && { to }),
            });
            onEvent?.(event);
          }
          if (events.length < PAGE) return;
        }
      };
      const timer = setInterval(follow, FOLLOW_MS);
      try {
        await engine.run(signal, { untilIdle: true, jobId });
      } catch (error) {
        logger.error('engine.failed', error, { job: jobId });
        throw error;
      } finally {
        clearInterval(timer);
        follow();
      }
      return report(jobId);
    },
    async close() {
      try {
        await sandbox.close();
      } finally {
        store.close();
        lock.release();
      }
    },
  };
}
