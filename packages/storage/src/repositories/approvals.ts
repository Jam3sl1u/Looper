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
  const grant = db.prepare(
    `UPDATE approvals SET status = 'GRANTED', actor = @actor, decided_at = @at
     WHERE id = @id AND status = 'PENDING' RETURNING *`,
  );
  return {
    insert: (record) =>
      decode(
        ApprovalRecord,
        insert.get({ ...record, subject: JSON.stringify(record.subject) }),
        'approvals',
      ),
    grant(id, actor, at) {
      const row = grant.get({ id, actor, at });
      if (row === undefined) {
        throw new StorageError('VERSION_CONFLICT', `approval ${id} is not open any more`);
      }
      return decode(ApprovalRecord, row, 'approvals');
    },
    get: (id) => decodeOptional(ApprovalRecord, byId.get(id), 'approvals'),
    listByJob: (jobId) => byJob.all(jobId).map((row) => decode(ApprovalRecord, row, 'approvals')),
  };
}
