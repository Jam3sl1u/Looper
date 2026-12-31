import type { JobRecord } from '../ports/index.js';
import { applyCommand } from './commit.js';
import type { EngineDeps } from './types.js';
import { lastCheckpoint, pinsOf } from './worktree.js';

type Git = Pick<EngineDeps, 'store' | 'workspace'>;

async function refsNow({ store, workspace }: Git, job: JobRecord) {
  const repository = store.repositories.get(job.repositoryId);
  if (!repository) throw new Error('the repository of the job is missing');
  const { sourceRef, baseRef } = job;
  const now = await workspace.currentRefs({ rootPath: repository.rootPath, sourceRef, baseRef });
  const { sourceCommit, baseCommit } = pinsOf(job);
  return { ...now, moved: now.source !== sourceCommit || now.base !== baseCommit };
}

/** Whether a branch is no longer where it was when the job started. */
export const refsMoved = async (deps: Git, job: JobRecord): Promise<boolean> =>
  (await refsNow(deps, job)).moved;

const MOVED = 'REFS_MOVED_MEANWHILE';

/**
 * Looks where the branches are now. A finished result turns stale when they moved, and valid again
 * when they moved back. Developers keep working while a job runs, so then it only leaves a note.
 */
export async function refresh(
  deps: Git & Pick<EngineDeps, 'clock' | 'ids'>,
  job: JobRecord,
): Promise<void> {
  if (job.sourceCommit === null) return;
  const { store, clock } = deps;
  const { source, base, moved } = await refsNow(deps, job);
  const isFinished = job.state === 'READY_TO_MERGE' || job.state === 'STALE';
  if (moved === (job.state === 'STALE')) return;
  store.tx(() => {
    const current = store.jobs.get(job.id);
    if (current?.version !== job.version) return;
    if (isFinished) {
      // The user merged the result into their own branch.
      const wasMerged = source === lastCheckpoint(deps, job)?.commitSha && base === job.baseCommit;
      const type = !moved ? 'REFS_RESTORED' : wasMerged ? 'RESULT_APPLIED' : 'REFS_MOVED';
      applyCommand(deps, current, { type });
      return;
    }
    const events = store.events.listAfter({ seq: 0, jobId: job.id, limit: 100_000 });
    if (events.some((event) => event.type === MOVED)) return;
    store.events.append({
      jobId: job.id,
      type: MOVED,
      attemptId: null,
      payload: {},
      at: clock.now(),
    });
  });
}
