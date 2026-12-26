import type { CheckpointRecord, JobRecord, Snapshot } from '../ports/index.js';
import { type RunContext, StageStop } from './types.js';

type Git = Pick<RunContext, 'store' | 'workspace' | 'clock'>;

export function worktreeOf({ worktreePath }: JobRecord): string {
  if (worktreePath === null) throw new Error('the job has no worktree yet');
  return worktreePath;
}
export function pinsOf({ sourceCommit, baseCommit, mergeBase }: JobRecord) {
  if (!sourceCommit || !baseCommit || !mergeBase) throw new Error('the job has no pinned commits');
  return { sourceCommit, baseCommit, mergeBase };
}

export const lastCheckpoint = (
  { store }: Pick<RunContext, 'store'>,
  job: JobRecord,
): CheckpointRecord | undefined => store.checkpoints.listByJob(job.id).at(-1);

/** The commit that the worktree must be at, as far as the engine has recorded it. */
export const expectedCommit = (context: Pick<RunContext, 'store'>, job: JobRecord): string =>
  lastCheckpoint(context, job)?.commitSha ?? pinsOf(job).sourceCommit;

/** Removes changes that no checkpoint covers. They are saved first, and an event says where. */
export async function saveAndDiscard(
  { store, workspace, clock }: Git,
  job: JobRecord,
  why: string,
): Promise<void> {
  const path = worktreeOf(job);
  const { head } = await workspace.snapshot(path);
  const content = await workspace.diff(path, head, null);
  store.tx(() => {
    const at = clock.now();
    const sha256 = store.artifacts.put({
      content,
      kind: 'discarded-diff',
      truncated: false,
      redacted: false,
      createdAt: at,
    });
    store.events.append({
      jobId: job.id,
      type: 'CHANGES_DISCARDED',
      attemptId: null,
      payload: { why, sha256 },
      at,
    });
  });
  await workspace.discardChanges(path);
}

/**
 * Makes sure that a stage starts from the recorded content. Changes left by an interrupted or
 * misbehaving stage are saved and removed. A commit we did not make stops the job, and nothing is
 * touched.
 */
export async function cleanWorktree(context: Git, job: JobRecord): Promise<Snapshot> {
  const path = worktreeOf(job);
  const snapshot = await context.workspace.snapshot(path);
  if (snapshot.head !== expectedCommit(context, job)) {
    throw new StageStop(
      'AMBIGUOUS_STATE',
      'the worktree has a commit that ReviewLoop did not make',
    );
  }
  if (snapshot.tree === snapshot.headTree) return snapshot;
  await saveAndDiscard(context, job, 'an earlier stage left changes');
  return context.workspace.snapshot(path);
}
