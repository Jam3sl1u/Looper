import {
  FINDING_PATCH_FIELDS,
  FindingHistoryRecord,
  FindingLinkRecord,
  FindingRecord,
  type FindingRepository,
  StorageError,
} from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { assignments, decode, withFlags } from '../rows.js';

export function createFindingRepository(db: Db): FindingRepository {
  const insert = db.prepare(
    `INSERT INTO findings (id, job_id, number, status, severity, category, blocking, file, symbol,
       start_line, end_line, title, body_json, fingerprint, first_review_id, created_at, updated_at)
     VALUES (@id, @jobId, (SELECT coalesce(max(number), 0) + 1 FROM findings WHERE job_id = @jobId),
       @status, @severity, @category, @blocking, @file, @symbol, @startLine, @endLine, @title,
       @body, @fingerprint, @firstReviewId, @createdAt, @updatedAt)
     RETURNING *`,
  );
  const byJob = db.prepare('SELECT * FROM findings WHERE job_id = ? ORDER BY number');
  const addHistory = db.prepare(
    `INSERT INTO finding_history (id, finding_id, attempt_id, actor, from_status, to_status,
       disposition, rationale, evidence_json, checkpoint_id, created_at)
     VALUES (@id, @findingId, @attemptId, @actor, @fromStatus, @toStatus, @disposition, @rationale,
       @evidence, @checkpointId, @createdAt)`,
  );
  const history = db.prepare(
    `SELECT h.* FROM finding_history h JOIN findings f ON f.id = h.finding_id
     WHERE f.job_id = ? ORDER BY h.created_at, h.id`,
  );
  const link = db.prepare(
    `INSERT INTO finding_links (finding_id, other_id, relation, score)
     VALUES (@findingId, @otherId, @relation, @score)
     ON CONFLICT DO UPDATE SET relation = excluded.relation, score = excluded.score`,
  );
  const links = db.prepare(
    `SELECT l.* FROM finding_links l JOIN findings f ON f.id = l.finding_id
     WHERE f.job_id = ? ORDER BY l.finding_id, l.other_id`,
  );
  const toFinding = (row: unknown) => decode(FindingRecord, withFlags(row, 'blocking'), 'findings');

  return {
    insert: (finding) =>
      toFinding(
        insert.get({
          ...finding,
          blocking: Number(finding.blocking),
          body: JSON.stringify(finding.body),
        }),
      ),
    update(id, { body, ...patch }, at) {
      const { sql, values } = assignments(patch, FINDING_PATCH_FIELDS);
      if (body) {
        sql.push('body_json = ?');
        values.push(JSON.stringify(body));
      }
      const row = db
        .prepare(
          `UPDATE findings SET ${[...sql, 'updated_at = ?'].join(', ')} WHERE id = ? RETURNING *`,
        )
        .get(...values, at, id);
      if (row === undefined) throw new StorageError('NOT_FOUND', `no finding ${id}`);
      return toFinding(row);
    },
    listByJob: (jobId) => byJob.all(jobId).map(toFinding),
    addHistory(entry) {
      addHistory.run({
        ...entry,
        evidence: entry.evidence === null ? null : JSON.stringify(entry.evidence),
      });
    },
    historyByJob: (jobId) =>
      history.all(jobId).map((row) => decode(FindingHistoryRecord, row, 'finding_history')),
    link(record) {
      link.run(record);
    },
    linksByJob: (jobId) =>
      links.all(jobId).map((row) => decode(FindingLinkRecord, row, 'finding_links')),
  };
}
