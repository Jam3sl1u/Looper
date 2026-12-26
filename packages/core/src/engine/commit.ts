import { type JobState, type Stage, TERMINAL_STATES } from '@reviewloop/contracts';
import { type EventOf, type MachineEvent, transition } from '../machine/index.js';
import type { AttemptRecord, AttemptResult, JobPatch, JobRecord } from '../ports/index.js';
import { type EngineDeps, EngineError, type RunContext, Superseded } from './types.js';

export interface ChangeOptions {
  /** The attempt that this change ends. */
  readonly attempt?: { readonly id: AttemptRecord['id']; readonly result: AttemptResult };
  /** Writes results in the same transaction. */
  readonly write?: (job: JobRecord) => void;
  /** Content of the worktree now. Needed where an iteration starts or ends. */
  readonly tree?: string;
  readonly patch?: JobPatch;
}

type Deps = Pick<EngineDeps, 'store' | 'clock' | 'ids'>;
const terminal: readonly JobState[] = TERMINAL_STATES;

function notificationPayload(event: MachineEvent, job: JobRecord): Record<string, unknown> {
  return {
    state: job.state,
    reasonCode: job.reasonCode,
    ...(event.type === 'QUESTION_RAISED' && { questionIds: event.questionIds }),
    ...(event.type === 'APPROVAL_REQUIRED' && { approvalId: event.approvalId }),
  };
}

/**
 * The only way a job changes its state. Results, job, event and notification are written in one
 * transaction, or not at all. Must be called inside `store.tx`.
 */
export function applyEvent(
  { store, clock, ids }: Deps,
  job: JobRecord,
  event: MachineEvent,
  { attempt, write, tree, patch }: ChangeOptions = {},
): JobRecord {
  const now = clock.now();
  const result = transition(job, event);
  if (!result.ok) throw new EngineError('ILLEGAL_TRANSITION', result.message);

  write?.(job);
  if (attempt) store.attempts.finish(attempt.id, attempt.result, now);

  const next = store.jobs.update(
    job.id,
    job.version,
    { ...result.patch, ...patch, ...(terminal.includes(result.to) && { finishedAt: now }) },
    now,
  );
  const opens = result.effects.some((effect) => effect.kind === 'OPEN_ITERATION');
  if (opens || result.to === 'READY_TO_MERGE') {
    if (tree === undefined) throw new Error(`${event.type} needs the current tree`);
    const last = store.iterations.listByJob(job.id).at(-1);
    if (last?.finishedAt === null) store.iterations.finish(last.id, tree, now);
    if (opens) {
      store.iterations.insert({
        id: ids.next('iteration'),
        jobId: job.id,
        number: next.iteration,
        startTree: tree,
        startedAt: now,
      });
    }
  }

  const { type, ...facts } = event;
  const { jobSeq } = store.events.append({
    jobId: job.id,
    type,
    attemptId: attempt?.id ?? null,
    payload: { transition: result.id, from: job.state, to: result.to, facts },
    at: now,
  });
  for (const effect of result.effects) {
    if (effect.kind !== 'NOTIFY') continue;
    store.outbox.enqueue({
      id: ids.next('notification'),
      dedupeKey: `${job.id}:${jobSeq}`,
      jobId: job.id,
      kind: effect.notification,
      payload: notificationPayload(event, next),
      at: now,
    });
  }
  return next;
}

/**
 * Runs `fn` in a transaction of the run that `context` belongs to. Fails if the run was stopped,
 * lost its leases, or if the job is no longer in the stage, or the attempt no longer active.
 */
export function inRun<T>(
  { store, clock, leases, signal, jobId }: RunContext,
  expected: { readonly stage: Stage; readonly attemptId?: string | undefined },
  fn: (job: JobRecord) => T,
): T {
  return store.tx(() => {
    if (signal.aborted) throw new Superseded('the run was stopped');
    for (const lease of leases()) store.leases.assertHeld(lease, clock.now());
    const job = store.jobs.get(jobId);
    if (job?.state !== expected.stage) throw new Superseded('the job is in another state');
    const active = store.attempts.active(jobId);
    if (active?.id !== expected.attemptId) throw new Superseded('the attempt is not active');
    return fn(job);
  });
}

/** Ends a stage: the results of its attempt and the transition they lead to. */
export function commit(
  context: RunContext,
  stage: Stage,
  event: MachineEvent,
  options: ChangeOptions = {},
): JobRecord {
  return inRun(context, { stage, attemptId: options.attempt?.id }, (job) =>
    applyEvent(context, job, event, options),
  );
}

export const stopEvent = (
  reason: EventOf<'STOP_RULE_HIT'>['reason'],
  detail: string,
): EventOf<'STOP_RULE_HIT'> => ({ type: 'STOP_RULE_HIT', reason, detail });

/** A change the user asked for. It ends whatever the job is doing. Call inside `store.tx`. */
export function applyCommand(
  deps: Deps,
  job: JobRecord,
  event: MachineEvent,
  options: Omit<ChangeOptions, 'attempt'> = {},
): JobRecord {
  const active = deps.store.attempts.active(job.id);
  return applyEvent(deps, job, event, {
    ...options,
    ...(active && { attempt: { id: active.id, result: { status: 'CANCELLED' } } }),
  });
}
