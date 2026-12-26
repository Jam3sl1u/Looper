import { ApprovalRecord, type ApprovalRepository } from '@reviewloop/core/ports';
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
  return {
    insert: (record) =>
      decode(
        ApprovalRecord,
        insert.get({ ...record, subject: JSON.stringify(record.subject) }),
        'approvals',
      ),
    get: (id) => decodeOptional(ApprovalRecord, byId.get(id), 'approvals'),
    listByJob: (jobId) => byJob.all(jobId).map((row) => decode(ApprovalRecord, row, 'approvals')),
  };
}
