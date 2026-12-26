import { OutboxRecord, type OutboxRepository, StorageError } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode, requireTx } from '../rows.js';

export function createOutboxRepository(db: Db): OutboxRepository {
  const insert = db.prepare(
    `INSERT INTO outbox (id, dedupe_key, job_id, kind, payload_json, status, next_try_at)
     VALUES (?, ?, ?, ?, ?, 'PENDING', ?) ON CONFLICT (dedupe_key) DO NOTHING`,
  );
  const claim = db.prepare(
    `UPDATE outbox SET status = 'SENDING', tries = tries + 1
     WHERE id IN (SELECT id FROM outbox WHERE status = 'PENDING' AND next_try_at <= ?
                  ORDER BY next_try_at, id LIMIT ?)
     RETURNING *`,
  );
  const sent = db.prepare(
    "UPDATE outbox SET status = 'SENT', sent_at = ? WHERE id = ? AND status = 'SENDING'",
  );
  const retry = db.prepare(
    "UPDATE outbox SET status = 'PENDING', next_try_at = ? WHERE id = ? AND status = 'SENDING'",
  );
  const fail = db.prepare(
    "UPDATE outbox SET status = 'FAILED' WHERE id = ? AND status = 'SENDING'",
  );
  const requeue = db.prepare("UPDATE outbox SET status = 'PENDING' WHERE status = 'SENDING'");
  const expectOne = (result: { changes: number }, id: string): void => {
    if (result.changes === 0) {
      throw new StorageError('VERSION_CONFLICT', `notification ${id} is not being sent`);
    }
  };
  return {
    enqueue(n) {
      requireTx(db, 'outbox.enqueue');
      const payload = JSON.stringify(n.payload);
      return insert.run(n.id, n.dedupeKey, n.jobId, n.kind, payload, n.at).changes === 1;
    },
    claimDue: (now, limit) =>
      claim
        .all(now, limit)
        .map((row) => decode(OutboxRecord, row, 'outbox'))
        // RETURNING gives no order.
        .sort((a, b) => a.nextTryAt - b.nextTryAt || (a.id < b.id ? -1 : 1)),
    markSent: (id, at) => {
      expectOne(sent.run(at, id), id);
    },
    markUndelivered: (id, nextTryAt) => {
      expectOne(nextTryAt === null ? fail.run(id) : retry.run(nextTryAt, id), id);
    },
    requeueInterrupted: () => requeue.run().changes,
  };
}
