import { AttemptRecord, type AttemptRepository, StorageError } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode, decodeOptional } from '../rows.js';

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

  const setTranscript = db.prepare('UPDATE stage_attempts SET transcript_sha256 = ? WHERE id = ?');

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
    setTranscript: (id, sha256) => void setTranscript.run(sha256, id),
    finish: (id, { status, servedModel = null, errorCode = null, errorDetail = null }, at) =>
      changed(finish.get(status, servedModel, errorCode, errorDetail, at, id), id, 'finish'),
  };
}
