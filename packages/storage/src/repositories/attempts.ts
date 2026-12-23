import {
  AttemptStatus,
  BillingMode,
  Effort,
  GitObjectId,
  idSchema,
  ProviderId,
  Sha256,
  Stage,
  Timestamp,
} from '@reviewloop/contracts';
import { z } from 'zod';
import type { Db } from '../db.js';
import { StorageError } from '../error.js';
import { decode, decodeOptional } from '../rows.js';

export const AttemptRecord = z.strictObject({
  id: idSchema('attempt'),
  jobId: idSchema('job'),
  iterationId: idSchema('iteration').nullable(),
  stage: Stage,
  /** Counts from 1 for each job and stage. */
  ordinal: z.int().positive(),
  status: AttemptStatus,
  inputTree: GitObjectId.nullable(),
  inputSha256: Sha256.nullable(),
  configHash: Sha256,
  promptVersionId: idSchema('promptVersion').nullable(),
  provider: ProviderId.nullable(),
  requestedModel: z.string().nullable(),
  /** Null when the provider does not report it. */
  servedModel: z.string().nullable(),
  effort: Effort.nullable(),
  authMode: BillingMode.nullable(),
  pid: z.int().positive().nullable(),
  /** Together with `pid`, tells our process from a later one that got the same number. */
  processStartedAt: z.string().nullable(),
  errorCode: z.string().nullable(),
  errorDetail: z.string().nullable(),
  createdAt: Timestamp,
  startedAt: Timestamp.nullable(),
  finishedAt: Timestamp.nullable(),
});
export type AttemptRecord = z.infer<typeof AttemptRecord>;

type Input =
  | 'iterationId'
  | 'inputTree'
  | 'inputSha256'
  | 'promptVersionId'
  | 'provider'
  | 'requestedModel'
  | 'effort'
  | 'authMode';
export type NewAttempt = Pick<
  AttemptRecord,
  'id' | 'jobId' | 'stage' | 'configHash' | 'createdAt'
> &
  Partial<Pick<AttemptRecord, Input>>;

export interface AttemptResult {
  readonly status: Exclude<AttemptStatus, 'PREPARED' | 'RUNNING'>;
  readonly servedModel?: string | null;
  readonly errorCode?: string | null;
  readonly errorDetail?: string | null;
}

export interface AttemptRepository {
  /** Creates a PREPARED attempt with the next ordinal. A job can have one active attempt. */
  insert(attempt: NewAttempt): AttemptRecord;
  get(id: string): AttemptRecord | undefined;
  /** The PREPARED or RUNNING attempt of a job. */
  active(jobId: string): AttemptRecord | undefined;
  listByJob(jobId: string): AttemptRecord[];
  /** PREPARED to RUNNING. */
  start(
    id: string,
    process: { pid: number; processStartedAt: string } | null,
    at: number,
  ): AttemptRecord;
  /** PREPARED or RUNNING to a final status. */
  finish(id: string, result: AttemptResult, at: number): AttemptRecord;
}

export function createAttemptRepository(db: Db): AttemptRepository {
  const insert = db.prepare(
    `INSERT INTO stage_attempts (id, job_id, iteration_id, stage, ordinal, status, input_tree,
       input_sha256, config_hash, prompt_version_id, provider, requested_model, effort, auth_mode,
       created_at)
     VALUES (@id, @jobId, @iterationId, @stage,
       (SELECT coalesce(max(ordinal), 0) + 1 FROM stage_attempts
        WHERE job_id = @jobId AND stage = @stage),
       'PREPARED', @inputTree, @inputSha256, @configHash, @promptVersionId, @provider,
       @requestedModel, @effort, @authMode, @createdAt)
     RETURNING *`,
  );
  const select = db.prepare('SELECT * FROM stage_attempts WHERE id = ?');
  const active = db.prepare(
    "SELECT * FROM stage_attempts WHERE job_id = ? AND status IN ('PREPARED', 'RUNNING')",
  );
  const byJob = db.prepare('SELECT * FROM stage_attempts WHERE job_id = ? ORDER BY created_at, id');
  const start = db.prepare(
    `UPDATE stage_attempts SET status = 'RUNNING', pid = ?, process_started_at = ?, started_at = ?
     WHERE id = ? AND status = 'PREPARED' RETURNING *`,
  );
  const finish = db.prepare(
    `UPDATE stage_attempts SET status = ?, served_model = ?, error_code = ?, error_detail = ?,
       finished_at = ?
     WHERE id = ? AND status IN ('PREPARED', 'RUNNING') RETURNING *`,
  );

  const changed = (row: unknown, id: string, action: string): AttemptRecord => {
    if (row !== undefined) return decode(AttemptRecord, row, 'stage_attempts');
    if (select.get(id) === undefined) throw new StorageError('NOT_FOUND', `no attempt ${id}`);
    throw new StorageError('VERSION_CONFLICT', `attempt ${id} can no longer ${action}`);
  };

  return {
    insert(attempt) {
      const row = insert.get({
        iterationId: null,
        inputTree: null,
        inputSha256: null,
        promptVersionId: null,
        provider: null,
        requestedModel: null,
        effort: null,
        authMode: null,
        ...attempt,
      });
      return decode(AttemptRecord, row, 'stage_attempts');
    },
    get: (id) => decodeOptional(AttemptRecord, select.get(id), 'stage_attempts'),
    active: (jobId) => decodeOptional(AttemptRecord, active.get(jobId), 'stage_attempts'),
    listByJob: (jobId) =>
      byJob.all(jobId).map((row) => decode(AttemptRecord, row, 'stage_attempts')),
    start: (id, process, at) =>
      changed(
        start.get(process?.pid ?? null, process?.processStartedAt ?? null, at, id),
        id,
        'start',
      ),
    finish: (id, { status, servedModel = null, errorCode = null, errorDetail = null }, at) =>
      changed(finish.get(status, servedModel, errorCode, errorDetail, at, id), id, 'finish'),
  };
}
