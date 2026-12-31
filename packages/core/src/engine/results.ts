import type { ApplyOperationRecord, JobRecord } from '../ports/index.js';
import { WorkspaceError } from '../ports/index.js';
import { applyCommand } from './commit.js';
import { refresh } from './freshness.js';
import { type EngineDeps, EngineError } from './types.js';
import { expectedCommit, lastCheckpoint, pinsOf, saveAndDiscard } from './worktree.js';

type Deps = Pick<EngineDeps, 'store' | 'workspace' | 'clock' | 'ids'>;

export interface ApplyRequest {
  readonly mode: ApplyOperationRecord['mode'];
  /** A branch of the user, by its full name. */
  readonly targetRef: string;
  /** Where the user saw it. Without it, where it is now. */
  readonly expectedTargetCommit?: string | undefined;
}

const rootOf = ({ store }: Deps, job: JobRecord): string => {
  const repository = store.repositories.get(job.repositoryId);
  if (!repository) throw new Error('the repository of the job is missing');
  return repository.rootPath;
};

function finish(
  { store, clock, ids }: Deps,
  { id, jobId }: Pick<ApplyOperationRecord, 'id' | 'jobId'>,
  status: 'SUCCEEDED' | 'CONFLICT' | 'FAILED',
): void {
  store.tx(() => {
    store.applyOperations.finish(id, status, clock.now());
    const job = store.jobs.get(jobId);
    if (status !== 'SUCCEEDED' || !job || job.finishedAt !== null) return;
    // The move of the target may have looked like a stale result meanwhile.
    const ready =
      job.state === 'STALE'
        ? applyCommand({ store, clock, ids }, job, { type: 'REFS_RESTORED' })
        : job;
    applyCommand({ store, clock, ids }, ready, { type: 'RESULT_APPLIED' });
  });
}

/** Brings a ready result into a branch of the user. Never pushes. */
export async function applyResult(
  deps: Deps,
  jobId: string,
  request: ApplyRequest,
): Promise<{ readonly commit: string }> {
  const { store, workspace, clock, ids } = deps;
  const { mode, targetRef } = request;
  const known = store.jobs.get(jobId);
  if (!known) throw new EngineError('NOT_FOUND', `there is no job ${jobId}`);
  await refresh(deps, known);
  const job = store.jobs.get(jobId) ?? known;
  if (job.state !== 'READY_TO_MERGE') {
    throw new EngineError('ILLEGAL_TRANSITION', `only a ready result can be applied: ${job.state}`);
  }
  if (!targetRef.startsWith('refs/heads/')) {
    throw new EngineError('INVALID_TARGET', 'the target must be a branch of yours');
  }
  const checkpoint = lastCheckpoint(deps, job);
  if (!checkpoint) throw new EngineError('NO_CHECKPOINT', 'nothing had to be changed');
  const rootPath = rootOf(deps, job);
  const { source: now } = await workspace.currentRefs({
    rootPath,
    sourceRef: targetRef,
    baseRef: targetRef,
  });
  if (now === null) throw new EngineError('INVALID_TARGET', `there is no branch ${targetRef}`);
  const from = request.expectedTargetCommit ?? now;
  const to = await workspace.prepareApply({
    rootPath,
    mode,
    target: from,
    sourceCommit: pinsOf(job).sourceCommit,
    resultCommit: checkpoint.commitSha,
    message: `Apply the fixes of ReviewLoop\n\nReviewLoop-Job: ${job.id}`,
  });
  const operation = { id: ids.next('applyOperation'), jobId: job.id };
  store.applyOperations.insert({
    ...operation,
    mode,
    targetRef,
    expectedBefore: from,
    expectedAfter: to,
    createdAt: clock.now(),
  });
  try {
    await workspace.moveBranch({ rootPath, ref: targetRef, from, to });
  } catch (error) {
    // Anything else may have happened halfway. The next start of the engine looks.
    if (error instanceof WorkspaceError) finish(deps, operation, 'CONFLICT');
    throw error;
  }
  finish(deps, operation, 'SUCCEEDED');
  return { commit: to };
}

/** After a crash, the target says whether an operation took place. */
export async function settleApplies(deps: Deps): Promise<void> {
  for (const operation of deps.store.applyOperations.listStarted()) {
    const job = deps.store.jobs.get(operation.jobId);
    if (!job) continue;
    const { targetRef, expectedAfter } = operation;
    const { source } = await deps.workspace
      .currentRefs({ rootPath: rootOf(deps, job), sourceRef: targetRef, baseRef: targetRef })
      .catch(() => ({ source: null }));
    finish(
      deps,
      operation,
      expectedAfter !== null && source === expectedAfter ? 'SUCCEEDED' : 'FAILED',
    );
  }
}

/**
 * Removes the worktree and, on demand, the branch of a job that has ended. Changes that were never
 * committed are kept as a file. A commit of someone else stops it.
 */
export async function discardResult(
  deps: Deps,
  jobId: string,
  branch: 'delete' | 'keep unless merged',
): Promise<JobRecord> {
  const { store, workspace, clock } = deps;
  const job = store.jobs.get(jobId);
  if (!job) throw new EngineError('NOT_FOUND', `there is no job ${jobId}`);
  if (job.finishedAt === null) {
    throw new EngineError('ILLEGAL_TRANSITION', 'cancel or accept the job first');
  }
  const { worktreePath: path } = job;
  if (path === null) return job;
  const expected = expectedCommit(deps, job);
  const snapshot = await workspace.snapshot(path);
  if (snapshot.head !== expected) {
    throw new WorkspaceError(
      'AMBIGUOUS_STATE',
      `${path} has a commit that ReviewLoop did not make. Move it to a branch of yours first`,
    );
  }
  if (snapshot.tree !== snapshot.headTree) await saveAndDiscard(deps, job, 'the job was removed');
  const isRemoved =
    branch === 'delete' ||
    (await workspace.isKeptElsewhere(rootOf(deps, job), job.branch ?? '', expected));
  await workspace.remove(path, isRemoved ? expected : null);
  return store.tx(() => {
    const current = store.jobs.get(job.id) ?? job;
    return store.jobs.update(
      job.id,
      current.version,
      { worktreePath: null, ...(isRemoved && { branch: null }) },
      clock.now(),
    );
  });
}
