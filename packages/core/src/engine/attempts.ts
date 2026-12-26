import { ProviderErrorKind, type Stage } from '@reviewloop/contracts';
import {
  type AttemptRecord,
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

/** The transition for a failed stage. Undefined when nothing may be written. */
function eventFor(error: unknown): MachineEvent | undefined {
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
      ? { type: 'RATE_LIMIT_HIT', retryAt: error.resetsAt }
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
 * never look like progress. Errors that forbid writing are passed on.
 */
export async function stopOnError(
  context: RunContext,
  stage: Stage,
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } catch (error) {
    const event = eventFor(error);
    if (event === undefined || context.signal.aborted) throw error;
    const attempt = context.store.attempts.active(context.jobId);
    commit(context, stage, event, {
      ...(attempt && {
        attempt: {
          id: attempt.id,
          result: {
            status: 'FAILED',
            errorCode: codeOf(error),
            errorDetail: error instanceof Error ? error.message : null,
          },
        },
      }),
    });
  }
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
