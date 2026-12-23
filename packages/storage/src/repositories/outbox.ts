import { idSchema, NotificationKind, OutboxStatus, Timestamp } from '@reviewloop/contracts';
import { z } from 'zod';
import type { Db } from '../db.js';
import { StorageError } from '../error.js';
import { decode, requireTx } from '../rows.js';

export const OutboxRecord = z.strictObject({
  id: idSchema('notification'),
  dedupeKey: z.string(),
  jobId: idSchema('job'),
  kind: NotificationKind,
  payload: z.record(z.string(), z.unknown()),
  status: OutboxStatus,
  tries: z.int().nonnegative(),
  nextTryAt: Timestamp,
  sentAt: Timestamp.nullable(),
});
export type OutboxRecord = z.infer<typeof OutboxRecord>;
export type NewNotification = Omit<OutboxRecord, 'status' | 'tries' | 'nextTryAt' | 'sentAt'> & {
  readonly at: number;
};

export interface OutboxRepository {
  /**
   * Queues a notification in the transaction of the change it is about. Returns false if one with
   * the same dedupe key exists, whatever its status.
   */
  enqueue(notification: NewNotification): boolean;
  /** Takes due notifications for delivery: they become SENDING, with one more try. */
  claimDue(now: number, limit: number): OutboxRecord[];
  markSent(id: string, at: number): void;
  /** Schedules another try, or gives up when `nextTryAt` is null. */
  markUndelivered(id: string, nextTryAt: number | null): void;
  /** At startup: notifications that were being sent during a crash are sent again. */
  requeueInterrupted(): number;
}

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
