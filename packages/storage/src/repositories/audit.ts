import type { AuditEntry, AuditRepository } from '@reviewloop/core/ports';
import type { Db } from '../db.js';

export function createAuditRepository(db: Db): AuditRepository {
  const insert = db.prepare(
    `INSERT INTO audit_log (actor, action, subject, detail_json, created_at)
     VALUES (@actor, @action, @subject, @detail, @at)`,
  );
  const newest = db.prepare<[number], Omit<AuditEntry, 'detail'> & { detail: string }>(
    `SELECT actor, action, subject, detail_json AS detail, created_at AS at
     FROM audit_log ORDER BY id DESC LIMIT ?`,
  );
  return {
    append: (entry) => {
      insert.run({ ...entry, detail: JSON.stringify(entry.detail) });
    },
    list: (limit) =>
      newest
        .all(limit)
        .map((row) => ({ ...row, detail: JSON.parse(row.detail) as AuditEntry['detail'] })),
  };
}
