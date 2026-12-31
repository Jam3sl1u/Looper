import { createPromptRenderer, resolveAppPaths } from '@reviewloop/config';
import { type EventEnvelope, type Remedy, WORK_STATES } from '@reviewloop/contracts';
import {
  type Actor,
  type AnswerRequest,
  createEngine,
  type DecisionRequest,
  type EngineDeps,
  type JobRecord,
} from '@reviewloop/core';
import { createGit, createGitWorkspace } from '@reviewloop/git';
import { createDesktopNotifier, type Notifier, runDelivery } from '@reviewloop/notifications';
import {
  createRedactor,
  createSandboxRunner,
  endLeftover,
  type Environment,
} from '@reviewloop/security';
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
  /** Instead of the desktop, for tests. */
  readonly notify?: Notifier;
  /** Changes the parts of the engine, for tests that end it at an exact point. */
  readonly wrap?: (deps: EngineDeps) => EngineDeps;
}

export interface Runtime {
  /** Creates a job. It does not run yet. */
  start(request: StartRequest): Promise<StartedJob>;
  /**
   * Lets a job that was stopped, paused, rate limited or blocked go on. A blocked one that is given
   * no remedy just tries again. It does not run yet.
   */
  resume(jobId: string, remedy?: Remedy): JobReport;
  /** Newest first. */
  list(limit: number): JobReport[];
  answer(questionId: string, answer: AnswerRequest): JobReport;
  decide(approvalId: string, request: DecisionRequest): JobReport;
  cancel(jobId: string): JobReport;
  /** Ends a ready job without applying its result. */
  accept(jobId: string): Promise<JobReport>;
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
export function openRuntime(options: RuntimeOptions): Runtime {
  const { env, home, providers } = options;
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
  store.leases.expireAll();
  const redactor = createRedactor(env);
  const logger = createLogger({ logDir, redactor, now: systemClock.now });
  const sandbox = createSandboxRunner();
  const ids = createIdSource();
  const token = (): string => randomBytes(12).toString('hex');
  const deps: EngineDeps = {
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
  };
  const engine = createEngine(options.wrap?.(deps) ?? deps);
  const by: Actor = { actor: 'user', client: 'cli' };
  const delivery = {
    store,
    clock: systemClock,
    notify: options.notify ?? createDesktopNotifier(process.platform, env),
  };

  /** Agents of an engine that was killed must not work in a worktree that is used again. */
  async function endLeftovers(): Promise<void> {
    const jobs = store.jobs.list({ states: WORK_STATES, limit: PAGE });
    await Promise.all(
      jobs.map(async ({ id }) => {
        const attempt = store.attempts.active(id);
        if (!attempt?.pid || attempt.processStartedAt === null) return;
        await endLeftover({ pid: attempt.pid, startedAt: attempt.processStartedAt });
      }),
    );
  }
  let settled: Promise<void> | undefined;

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
    resume(jobId, remedy) {
      const { state } = find(jobId);
      if (state === 'BLOCKED') engine.resume(jobId, remedy ?? { kind: 'RETRY' }, by);
      else if (remedy || state === 'PAUSED' || state === 'RATE_LIMITED') {
        engine.resume(jobId, remedy, by);
      }
      return report(jobId);
    },
    list: (limit) => store.jobs.list({ limit }).map((job) => reportOn(store, job)),
    answer: (questionId, answer) => report(engine.answer(questionId, answer, by).id),
    decide: (approvalId, request) => report(engine.decide(approvalId, request, by).id),
    cancel: (jobId) => report(engine.cancel(jobId, by).id),
    accept: async (jobId) => report((await engine.accept(jobId, by)).id),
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
      const finished = new AbortController();
      const delivering = runDelivery(delivery, finished.signal);
      try {
        await (settled ??= endLeftovers());
        await engine.run(signal, { untilIdle: true, jobId });
      } catch (error) {
        logger.error('engine.failed', error, { job: jobId });
        throw error;
      } finally {
        clearInterval(timer);
        finished.abort();
        await delivering;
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
