import { CheckpointRecord, type CheckpointRepository, StorageError } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode } from '../rows.js';

export function createCheckpointRepository(db: Db): CheckpointRepository {
  const insert = db.prepare(
    `INSERT INTO checkpoints (id, job_id, attempt_id, commit_sha, parent_sha, tree, created_at)
     VALUES (@id, @jobId, @attemptId, @commitSha, @parentSha, @tree, @createdAt)`,
  );
  const setValidation = db.prepare('UPDATE checkpoints SET validation = ? WHERE id = ?');
  const byJob = db.prepare('SELECT * FROM checkpoints WHERE job_id = ? ORDER BY created_at, id');
  return {
    insert(record) {
      insert.run(record);
    },
    setValidation(id, validation) {
      if (setValidation.run(validation, id).changes === 0) {
        throw new StorageError('NOT_FOUND', `no checkpoint ${id}`);
      }
    },
    listByJob: (jobId) =>
      byJob.all(jobId).map((row) => decode(CheckpointRecord, row, 'checkpoints')),
  };
}
