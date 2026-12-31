import { createPromptRenderer, resolveAppPaths } from '@reviewloop/config';
import {
  type ApplyResponse,
  type ChangedFiles,
  type DiscardRequest,
  type EventEnvelope,
  type JobDetails,
  type JobHistory,
  type JobSummary,
  type Remedy,
  type StartJobRequest,
  type StartJobResponse,
  WORK_STATES,
} from '@reviewloop/contracts';
import {
  type Actor,
  type AnswerRequest,
  type ApplyRequest,
  createEngine,
  type DecisionRequest,
  type EngineDeps,
  EngineError,
  type JobRecord,
} from '@reviewloop/core';
import { createGit, createGitWorkspace, listChanges, patchOf, readFileAt } from '@reviewloop/git';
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
import { diagnose } from './diagnose.js';
import type { DoctorReport } from './doctor.js';
import { createLogger } from './logging.js';
import { createProviders } from './providers.js';
import { detailsOf, historyOf, summaryOf } from './report.js';
import { startJob } from './start.js';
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
  /** A private directory of this user. */
  readonly dataDir: string;
  start(request: StartJobRequest, by?: Actor): Promise<StartJobResponse>;
  details(jobId: string): JobDetails;
  /** Newest first. */
  list(filter: { readonly before?: string; readonly limit: number }): JobSummary[];
  history(jobId: string): JobHistory;
  /** Text that belongs to a job, by its hash. */
  log(jobId: string, sha256: string): Buffer;
  /** What ReviewLoop changed, in all or in one round of fixes. */
  changes(jobId: string, iteration?: number): Promise<ChangedFiles>;
  /** The same as a patch. */
  patch(jobId: string, iteration?: number): Promise<Buffer>;
  /** A text file at one of the commits of a job, or null. */
  file(jobId: string, commit: string, path: string): Promise<string | null>;
  pause(jobId: string, by?: Actor): JobDetails;
  /** Lets a job go on that was stopped or blocked. */
  resume(jobId: string, remedy?: Remedy, by?: Actor): JobDetails;
  cancel(jobId: string, by?: Actor): JobDetails;
  answer(jobId: string, questionId: string, answer: AnswerRequest, by?: Actor): JobDetails;
  decide(jobId: string, approvalId: string, request: DecisionRequest, by?: Actor): JobDetails;
  /** Ends a ready job without applying its result. */
  accept(jobId: string, by?: Actor): Promise<JobDetails>;
  apply(jobId: string, request: ApplyRequest, by?: Actor): Promise<ApplyResponse>;
  discard(jobId: string, branch: DiscardRequest['branch'], by?: Actor): Promise<JobDetails>;
  /** Events after a position, oldest first. */
  events(from: {
    readonly seq: number;
    readonly jobId?: string;
    readonly limit: number;
  }): EventEnvelope[];
  lastSeq(): number;
  doctor(signal: AbortSignal): Promise<DoctorReport>;
  /** Works on every job and shows notifications, until the signal is aborted. */
  serve(signal: AbortSignal): Promise<void>;
  logError(event: string, error: unknown): void;
  close(): Promise<void>;
}

/** Whoever can use this data directory. */
const LOCAL_USER: Actor = { actor: 'user', client: 'cli' };
/** How often to look for new events to log. */
const FOLLOW_MS = 1000;
const PAGE = 200;

/** The engine with all its real parts, on the data of this user. */
export function openRuntime(options: RuntimeOptions): Runtime {
  const { env, home, providers } = options;
  const paths = resolveAppPaths({ platform: process.platform, home, env });
  const { configDir, dataDir, logDir } = paths;
  const lock = acquireInstanceLock(dataDir);
  if (!lock) {
    throw new RuntimeError('ALREADY_RUNNING', 'ReviewLoop is already running for this user.');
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

  const find = (jobId: string): JobRecord => {
    const job = store.jobs.get(jobId);
    if (!job) throw new RuntimeError('JOB_NOT_FOUND', `there is no job ${jobId}`);
    return job;
  };
  const details = (jobId: string): JobDetails => detailsOf(store, find(jobId));
  const git = createGit(env);
  const rootOf = (job: JobRecord): string => {
    const repository = store.repositories.get(job.repositoryId);
    if (!repository) throw new Error('the repository of the job is missing');
    return repository.rootPath;
  };

  function range(job: JobRecord, iteration?: number): { from: string; to: string } {
    const checkpoints = store.checkpoints.listByJob(job.id);
    const ofIteration = (attemptId: string): number | undefined => {
      const id = store.attempts.get(attemptId)?.iterationId;
      return store.iterations.listByJob(job.id).find((i) => i.id === id)?.number;
    };
    const wanted =
      iteration === undefined
        ? checkpoints
        : checkpoints.filter((c) => ofIteration(c.attemptId) === iteration);
    const [first, last] = [wanted[0], wanted.at(-1)];
    if (!first || !last) throw new EngineError('NO_CHECKPOINT', 'nothing was changed yet');
    return { from: first.parentSha, to: last.commitSha };
  }

  const belongsTo = (what: string, id: string, jobId: string, owner?: string | null): void => {
    if (owner !== find(jobId).id) {
      throw new EngineError('NOT_FOUND', `${jobId} has no ${what} ${id}`);
    }
  };

  return {
    dataDir,
    start: (request, by) =>
      startJob(
        {
          git,
          store,
          engine,
          ids,
          configDir,
          now: systemClock.now,
          actor: by?.actor ?? 'user',
        },
        request,
      ),
    details,
    list: (filter) => store.jobs.list(filter).map((job) => summaryOf(store, job)),
    history: (jobId) => historyOf(store, find(jobId)),
    log(jobId, sha256) {
      const logs = historyOf(store, find(jobId)).attempts.flatMap((a) => a.logs);
      if (!logs.some((log) => log.sha256 === sha256)) {
        throw new EngineError('NOT_FOUND', `${jobId} has no log ${sha256}`);
      }
      return store.artifacts.get(sha256);
    },
    async changes(jobId, iteration) {
      const job = find(jobId);
      const { from, to } = range(job, iteration);
      return { from, to, items: await listChanges(git, rootOf(job), from, to) };
    },
    patch(jobId, iteration) {
      const job = find(jobId);
      const { from, to } = range(job, iteration);
      return patchOf(git, rootOf(job), from, to);
    },
    file(jobId, commit, path) {
      const job = find(jobId);
      const commits = [
        job.sourceCommit,
        job.baseCommit,
        ...store.checkpoints.listByJob(job.id).map((c) => c.commitSha),
      ];
      if (!commits.includes(commit)) {
        throw new EngineError('NOT_FOUND', `${commit} is no commit of ${jobId}`);
      }
      return readFileAt(git, rootOf(job), commit, path);
    },
    pause: (jobId, by) => details(engine.pause(find(jobId).id, by).id),
    resume(jobId, remedy, by) {
      const { state } = find(jobId);
      if (state === 'BLOCKED') engine.resume(jobId, remedy ?? { kind: 'RETRY' }, by);
      // Everything else goes on by itself, or waits for something else than this.
      else if (remedy || state === 'PAUSED' || state === 'RATE_LIMITED') {
        engine.resume(jobId, remedy, by);
      }
      return details(jobId);
    },
    cancel: (jobId, by) => details(engine.cancel(find(jobId).id, by).id),
    answer(jobId, questionId, answer, by = LOCAL_USER) {
      belongsTo('question', questionId, jobId, store.questions.get(questionId)?.jobId);
      return details(engine.answer(questionId, answer, by).id);
    },
    decide(jobId, approvalId, request, by = LOCAL_USER) {
      belongsTo('approval', approvalId, jobId, store.approvals.get(approvalId)?.jobId);
      return details(engine.decide(approvalId, request, by).id);
    },
    accept: async (jobId, by) => details((await engine.accept(find(jobId).id, by)).id),
    apply: (jobId, request, by) => engine.apply(jobId, request, by),
    discard: async (jobId, branch, by) => details((await engine.discard(jobId, branch, by)).id),
    events: (from) => store.events.listAfter(from),
    lastSeq: () => store.events.lastSeq(),
    doctor: (signal) => diagnose({ env, home, signal }),
    async serve(signal) {
      let seq = store.events.lastSeq();
      const follow = (): void => {
        for (const event of store.events.listAfter({ seq, limit: PAGE })) {
          seq = event.seq;
          const { from, to } = event.payload;
          logger.info(`job.${event.type}`, {
            job: event.jobId,
            attempt: event.attemptId,
            ...(typeof from === 'string' && { from }),
            ...(typeof to === 'string' && { to }),
          });
        }
      };
      const timer = setInterval(follow, FOLLOW_MS);
      const finished = new AbortController();
      const delivering = runDelivery(delivery, finished.signal);
      try {
        await endLeftovers();
        await engine.run(signal);
      } catch (error) {
        logger.error('engine.failed', error, {});
        throw error;
      } finally {
        clearInterval(timer);
        finished.abort();
        await delivering;
        follow();
      }
    },
    logError: (event, error) => {
      logger.error(event, error, {});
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
