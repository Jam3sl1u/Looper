import { ApprovalRecord, type ApprovalRepository, StorageError } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode, decodeOptional } from '../rows.js';

export function createApprovalRepository(db: Db): ApprovalRepository {
  const insert = db.prepare(
    `INSERT INTO approvals (id, job_id, repository_id, kind, subject_hash, subject_json, status,
       created_at)
     VALUES (@id, @jobId, @repositoryId, @kind, @subjectHash, @subject, 'PENDING', @createdAt)
     RETURNING *`,
  );
  const byId = db.prepare('SELECT * FROM approvals WHERE id = ?');
  const byJob = db.prepare('SELECT * FROM approvals WHERE job_id = ? ORDER BY created_at, id');
  const forRepository = db.prepare(
    `SELECT 1 FROM approvals WHERE repository_id = ? AND kind = ? AND subject_hash = ?
       AND status = 'GRANTED' AND job_id IS NULL`,
  );
  const decide = db.prepare(
    `UPDATE approvals SET status = @status, actor = @actor, decided_at = @at
     WHERE id = @id AND status = 'PENDING' RETURNING *`,
  );
  return {
    insert: (record) =>
      decode(
        ApprovalRecord,
        insert.get({ ...record, subject: JSON.stringify(record.subject) }),
        'approvals',
      ),
    decide(id, decision) {
      const row = decide.get({ id, ...decision });
      if (row === undefined) {
        throw new StorageError('VERSION_CONFLICT', `approval ${id} is not open any more`);
      }
      return decode(ApprovalRecord, row, 'approvals');
    },
    isGrantedForRepository: (repositoryId, kind, subjectHash) =>
      forRepository.get(repositoryId, kind, subjectHash) !== undefined,
    get: (id) => decodeOptional(ApprovalRecord, byId.get(id), 'approvals'),
    listByJob: (jobId) => byJob.all(jobId).map((row) => decode(ApprovalRecord, row, 'approvals')),
  };
}
