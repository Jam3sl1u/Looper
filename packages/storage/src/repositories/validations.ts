import { CheckResult } from '@reviewloop/contracts';
import {
  StorageError,
  type ValidationRepository,
  ValidationRunRecord,
} from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode, withFlags } from '../rows.js';

export function createValidationRepository(db: Db): ValidationRepository {
  const start = db.prepare(
    `INSERT INTO validation_runs (id, attempt_id, kind, tree, config_hash, sandbox, started_at)
     VALUES (@id, @attemptId, @kind, @tree, @configHash, @sandbox, @startedAt)`,
  );
  const finish = db.prepare(
    'UPDATE validation_runs SET finished_at = ? WHERE id = ? AND finished_at IS NULL',
  );
  const addResult = db.prepare(
    `INSERT INTO check_results (id, run_id, check_name, required, argv_json, outcome, exit_code,
       duration_ms, failure_signature, pre_existing, mutated_files, log_sha256)
     VALUES (@id, @runId, @checkName, @required, @argv, @outcome, @exitCode, @durationMs,
       @failureSignature, @preExisting, @mutatedFiles, @logSha256)`,
  );
  const runs = db.prepare(
    `SELECT r.* FROM validation_runs r JOIN stage_attempts a ON a.id = r.attempt_id
     WHERE a.job_id = ? ORDER BY r.started_at, r.id`,
  );
  const results = db.prepare('SELECT * FROM check_results WHERE run_id = ? ORDER BY id');
  const toResult = (row: unknown) =>
    decode(
      CheckResult,
      withFlags(row, 'required', 'pre_existing', 'mutated_files'),
      'check_results',
    );
  return {
    start(run) {
      start.run(run);
    },
    addResult(result) {
      addResult.run({
        ...result,
        argv: JSON.stringify(result.argv),
        required: Number(result.required),
        preExisting: Number(result.preExisting),
        mutatedFiles: Number(result.mutatedFiles),
      });
    },
    finish(runId, at) {
      if (finish.run(at, runId).changes === 0) {
        throw new StorageError('NOT_FOUND', `no unfinished validation run ${runId}`);
      }
    },
    runsByJob: (jobId) =>
      (runs.all(jobId) as { id: string }[]).map((row) =>
        decode(
          ValidationRunRecord,
          { ...row, results: results.all(row.id).map(toResult) },
          'validation_runs',
        ),
      ),
  };
}
