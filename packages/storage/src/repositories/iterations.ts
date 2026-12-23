import { IterationRecord, type IterationRepository, StorageError } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode } from '../rows.js';

export function createIterationRepository(db: Db): IterationRepository {
  const insert = db.prepare(
    'INSERT INTO iterations (id, job_id, number, start_tree, started_at) VALUES (?, ?, ?, ?, ?)',
  );
  const finish = db.prepare('UPDATE iterations SET end_tree = ?, finished_at = ? WHERE id = ?');
  const byJob = db.prepare('SELECT * FROM iterations WHERE job_id = ? ORDER BY number');
  return {
    insert: (i) => {
      insert.run(i.id, i.jobId, i.number, i.startTree, i.startedAt);
    },
    finish: (id, endTree, at) => {
      if (finish.run(endTree, at, id).changes === 0) {
        throw new StorageError('NOT_FOUND', `no iteration ${id}`);
      }
    },
    listByJob: (jobId) => byJob.all(jobId).map((row) => decode(IterationRecord, row, 'iterations')),
  };
}
