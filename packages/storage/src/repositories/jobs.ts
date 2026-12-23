import {
  JOB_PATCH_FIELDS,
  JobRecord,
  type JobRepository,
  StorageError,
} from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { assignments, decode, decodeOptional } from '../rows.js';

export function createJobRepository(db: Db): JobRepository {
  const insert = db.prepare(
    `INSERT INTO jobs (id, repository_id, config_hash, state, source_ref, base_ref, limits_json,
                       supersedes_job_id, created_at, updated_at)
     VALUES (?, ?, ?, 'QUEUED', ?, ?, ?, ?, ?, ?) RETURNING *`,
  );
  const select = db.prepare('SELECT * FROM jobs WHERE id = ?');

  return {
    insert(job) {
      const row = insert.get(
        job.id,
        job.repositoryId,
        job.configHash,
        job.sourceRef,
        job.baseRef,
        JSON.stringify(job.limits),
        job.supersedesJobId ?? null,
        job.createdAt,
        job.createdAt,
      );
      return decode(JobRecord, row, 'jobs');
    },

    get: (id) => decodeOptional(JobRecord, select.get(id), 'jobs'),

    list({ states, repositoryId, before, limit }) {
      const where: string[] = [];
      const values: unknown[] = [];
      if (states) {
        where.push(`state IN (${states.map(() => '?').join(', ')})`);
        values.push(...states);
      }
      if (repositoryId !== undefined) {
        where.push('repository_id = ?');
        values.push(repositoryId);
      }
      if (before !== undefined) {
        where.push('(created_at, id) < (SELECT created_at, id FROM jobs WHERE id = ?)');
        values.push(before);
      }
      const filter = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      return db
        .prepare(`SELECT * FROM jobs ${filter} ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(...values, limit)
        .map((row) => decode(JobRecord, row, 'jobs'));
    },

    update(id, expectedVersion, { limits, ...patch }, at) {
      const { sql, values } = assignments(patch, JOB_PATCH_FIELDS);
      if (limits) {
        sql.push('limits_json = ?');
        values.push(JSON.stringify(limits));
      }
      const row = db
        .prepare(
          `UPDATE jobs SET ${[...sql, 'updated_at = ?', 'version = version + 1'].join(', ')}
           WHERE id = ? AND version = ? RETURNING *`,
        )
        .get(...values, at, id, expectedVersion);
      if (row !== undefined) return decode(JobRecord, row, 'jobs');
      if (select.get(id) === undefined) throw new StorageError('NOT_FOUND', `no job ${id}`);
      throw new StorageError(
        'VERSION_CONFLICT',
        `job ${id} changed since version ${expectedVersion}`,
      );
    },
  };
}
