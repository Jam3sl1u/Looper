import {
  GitObjectId,
  idSchema,
  JobState,
  ReasonCode,
  ResumeState,
  Sha256,
  Timestamp,
} from '@reviewloop/contracts';
import { z } from 'zod';
import type { Db } from '../db.js';
import { StorageError } from '../error.js';
import { assignments, decode, decodeOptional } from '../rows.js';

export const JobRecord = z.strictObject({
  id: idSchema('job'),
  repositoryId: idSchema('repository'),
  configHash: Sha256,
  state: JobState,
  resumeState: ResumeState.nullable(),
  resumeAttemptId: idSchema('attempt').nullable(),
  reasonCode: ReasonCode.nullable(),
  reasonDetail: z.string().nullable(),
  retryAt: Timestamp.nullable(),
  sourceRef: z.string(),
  baseRef: z.string(),
  sourceCommit: GitObjectId.nullable(),
  baseCommit: GitObjectId.nullable(),
  mergeBase: GitObjectId.nullable(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  iteration: z.int().nonnegative(),
  finalReviewCount: z.int().nonnegative(),
  /** Limits of this job. They start from its configuration and may be raised by the user. */
  limits: z.record(z.string(), z.number()),
  supersedesJobId: idSchema('job').nullable(),
  version: z.int().positive(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type JobRecord = z.infer<typeof JobRecord>;

export type NewJob = Pick<
  JobRecord,
  'id' | 'repositoryId' | 'configHash' | 'sourceRef' | 'baseRef' | 'limits' | 'createdAt'
> & { readonly supersedesJobId?: JobRecord['supersedesJobId'] };

const PATCHABLE = [
  'state',
  'resumeState',
  'resumeAttemptId',
  'reasonCode',
  'reasonDetail',
  'retryAt',
  'sourceCommit',
  'baseCommit',
  'mergeBase',
  'branch',
  'worktreePath',
  'iteration',
  'finalReviewCount',
  'finishedAt',
] as const satisfies readonly (keyof JobRecord)[];

/** Fields left out stay as they are. Use `null` to clear one. */
export type JobPatch = Partial<Pick<JobRecord, (typeof PATCHABLE)[number] | 'limits'>>;

export interface JobFilter {
  readonly states?: readonly JobState[];
  readonly repositoryId?: string;
  /** Only jobs older than this one, for paging. */
  readonly before?: string;
  readonly limit: number;
}

export interface JobRepository {
  /** Creates a job in state QUEUED. */
  insert(job: NewJob): JobRecord;
  get(id: string): JobRecord | undefined;
  /** Newest first. */
  list(filter: JobFilter): JobRecord[];
  /** Fails with VERSION_CONFLICT if the job changed since `expectedVersion` was read. */
  update(id: string, expectedVersion: number, patch: JobPatch, at: number): JobRecord;
}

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
      const { sql, values } = assignments(patch, PATCHABLE);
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
