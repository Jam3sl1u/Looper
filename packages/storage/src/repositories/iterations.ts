import { GitObjectId, idSchema, Timestamp } from '@reviewloop/contracts';
import { z } from 'zod';
import type { Db } from '../db.js';
import { StorageError } from '../error.js';
import { decode } from '../rows.js';

export const IterationRecord = z.strictObject({
  id: idSchema('iteration'),
  jobId: idSchema('job'),
  number: z.int().positive(),
  startTree: GitObjectId,
  endTree: GitObjectId.nullable(),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type IterationRecord = z.infer<typeof IterationRecord>;

export interface IterationRepository {
  insert(record: Omit<IterationRecord, 'endTree' | 'finishedAt'>): void;
  finish(id: string, endTree: string, at: number): void;
  listByJob(jobId: string): IterationRecord[];
}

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
