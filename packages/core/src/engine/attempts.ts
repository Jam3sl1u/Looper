import { ProviderErrorKind, type Stage } from '@reviewloop/contracts';
import {
  type AttemptRecord,
  type AttemptResult,
  type NewAttempt,
  ProviderError,
  SandboxUnavailableError,
  StorageError,
  WorkspaceError,
} from '../ports/index.js';
import type { MachineEvent } from '../machine/index.js';
import { commit, inRun, stopEvent } from './commit.js';
import { TimeoutError } from './timeout.js';
import { type RunContext, StageStop, Superseded } from './types.js';

const REASONS: Readonly<Record<ProviderErrorKind, StageStop['reason'] | null>> = {
  NOT_AUTHENTICATED: 'NOT_AUTHENTICATED',
  AUTH_MODE_MISMATCH: 'AUTH_MODE_MISMATCH',
  PAID_OVERAGE_DETECTED: 'PAID_OVERAGE_DETECTED',
  MODEL_UNAVAILABLE: 'MODEL_UNAVAILABLE',
  EFFORT_UNSUPPORTED: 'EFFORT_UNSUPPORTED',
  MODEL_SUBSTITUTED: 'MODEL_SUBSTITUTED',
  PROVIDER_REFUSED: 'PROVIDER_REFUSED',
  INVALID_AGENT_OUTPUT: 'INVALID_AGENT_OUTPUT',
  CAPABILITY_MISSING: 'CAPABILITY_MISSING',
  SANDBOX_UNAVAILABLE: 'SANDBOX_UNAVAILABLE',
  POLICY_VIOLATION: 'POLICY_VIOLATION',
  TIMEOUT: 'PROVIDER_ERROR',
  CANCELLED: 'PROVIDER_ERROR',
  TRANSIENT: 'PROVIDER_ERROR',
  PROVIDER_ERROR: 'PROVIDER_ERROR',
  // Waits instead of blocking.
  RATE_LIMITED: null,
};

/** A limit is over at the earliest after this, so that a wrong clock cannot make us hammer. */
const MIN_LIMIT_MS = 60_000;
/** Errors that pass by themselves are tried this often in all. */
const MAX_TRIES = 3;
const MIN_DELAY_MS = 2000;
const MAX_DELAY_MS = 60_000;

/** Exponential, with jitter. `failures` counts from 1. */
export function retryDelay(failures: number, random = Math.random()): number {
  const full = Math.min(MAX_DELAY_MS, MIN_DELAY_MS * 4 ** (failures - 1));
  return Math.max(MIN_DELAY_MS, Math.round(full * (0.5 + random / 2)));
}

/** The transition for a failed stage. Undefined when nothing may be written. */
function eventFor(error: unknown, now: number): MachineEvent | undefined {
  if (error instanceof Superseded) return undefined;
  if (error instanceof StorageError && error.code === 'LEASE_LOST') return undefined;
  if (error instanceof StageStop) return stopEvent(error.reason, error.detail);
  if (error instanceof SandboxUnavailableError) {
    return stopEvent('SANDBOX_UNAVAILABLE', error.message);
  }
  if (error instanceof WorkspaceError && error.code === 'AMBIGUOUS_STATE') {
    return stopEvent('AMBIGUOUS_STATE', error.message);
  }
  if (error instanceof TimeoutError) return stopEvent('PROVIDER_ERROR', error.message);
  if (error instanceof ProviderError) {
    const reason = REASONS[error.kind];
    return reason === null
      ? {
          type: 'RATE_LIMIT_HIT',
          retryAt: error.resetsAt && Math.max(error.resetsAt, now + MIN_LIMIT_MS),
        }
      : stopEvent(reason, error.message);
  }
  return {
    type: 'UNRECOVERABLE_ERROR',
    detail: error instanceof Error ? error.message : 'unknown error',
  };
}

const codeOf = (error: unknown): string =>
  error instanceof ProviderError
    ? error.kind
    : error instanceof StageStop
      ? error.reason
      : error instanceof Error
        ? error.name
        : 'UNKNOWN';

/**
 * Runs the work of a stage. Any error becomes a transition that stops the job, so a failure can
 * never look like progress. Errors that forbid writing are passed on. An error that may pass by
 * itself leaves the job where it is, and the result says how long to wait before the next try.
 */
export async function stopOnError(
  context: RunContext,
  stage: Stage,
  earlierFailures: number,
  work: () => Promise<void>,
): Promise<number | null> {
  const { store, clock, signal, jobId } = context;
  try {
    await work();
  } catch (error) {
    const event = eventFor(error, clock.now());
    if (event === undefined || signal.aborted) throw error;
    const attempt = store.attempts.active(jobId);
    const result: AttemptResult = {
      status: 'FAILED',
      errorCode: codeOf(error),
      errorDetail: error instanceof Error ? error.message : null,
    };
    const failures = earlierFailures + 1;
    if (
      attempt &&
      error instanceof ProviderError &&
      error.kind === 'TRANSIENT' &&
      failures < MAX_TRIES
    ) {
      const delayMs = retryDelay(failures);
      inRun(context, { stage, attemptId: attempt.id }, () => {
        store.attempts.finish(attempt.id, result, clock.now());
        store.events.append({
          jobId: attempt.jobId,
          type: 'RETRY_SCHEDULED',
          attemptId: attempt.id,
          payload: { stage, failures, delayMs },
          at: clock.now(),
        });
      });
      return delayMs;
    }
    commit(context, stage, event, attempt && { attempt: { id: attempt.id, result } });
  }
  return null;
}

/** Records that a stage starts. The attempt ends with `commit`. */
export function beginAttempt(
  context: RunContext,
  stage: Stage,
  input: Omit<NewAttempt, 'id' | 'jobId' | 'stage' | 'configHash' | 'createdAt'> = {},
): AttemptRecord {
  const { store, ids, clock } = context;
  return inRun(context, { stage }, (job) =>
    store.attempts.insert({
      id: ids.next('attempt'),
      jobId: job.id,
      stage,
      configHash: job.configHash,
      createdAt: clock.now(),
      iterationId: store.iterations.listByJob(job.id).at(-1)?.id ?? null,
      ...input,
    }),
  );
}
