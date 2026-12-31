import { ApplyOperationRecord, type ApplyOperationRepository } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode } from '../rows.js';

export function createApplyOperationRepository(db: Db): ApplyOperationRepository {
  const insert = db.prepare(
    `INSERT INTO apply_operations (id, job_id, mode, target_ref, expected_before, expected_after,
                                   status, created_at)
     VALUES (@id, @jobId, @mode, @targetRef, @expectedBefore, @expectedAfter, 'STARTED', @createdAt)`,
  );
  const finish = db.prepare(
    "UPDATE apply_operations SET status = ?, finished_at = ? WHERE id = ? AND status = 'STARTED'",
  );
  const started = db.prepare("SELECT * FROM apply_operations WHERE status = 'STARTED' ORDER BY id");
  const byJob = db.prepare('SELECT * FROM apply_operations WHERE job_id = ? ORDER BY id');
  const toRecord = (row: unknown) => decode(ApplyOperationRecord, row, 'apply_operations');
  return {
    insert: (operation) => {
      insert.run(operation);
    },
    finish: (id, status, at) => {
      finish.run(status, at, id);
    },
    listStarted: () => started.all().map(toRecord),
    listByJob: (jobId) => byJob.all(jobId).map(toRecord),
  };
}
