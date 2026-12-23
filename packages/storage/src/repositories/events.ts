import { EventEnvelope, SCHEMA_VERSION } from '@reviewloop/contracts';
import type { Db } from '../db.js';
import { decode, requireTx } from '../rows.js';

export type NewEvent = Pick<EventEnvelope, 'jobId' | 'type' | 'attemptId' | 'payload' | 'at'>;

export interface EventRepository {
  /** Must run in the transaction that makes the change the event describes. */
  append(event: NewEvent): EventEnvelope;
  /** Events after a position, oldest first, of one job or of all. */
  listAfter(query: { seq: number; jobId?: string; limit: number }): EventEnvelope[];
  /** Position of the newest event of a job, or 0. */
  lastSeq(jobId: string): number;
}

const COLUMNS =
  'schema_version, seq, job_id, job_seq, type, attempt_id, created_at AS at, payload_json';

export function createEventRepository(db: Db): EventRepository {
  const insert = db.prepare(
    `INSERT INTO events (job_id, job_seq, type, schema_version, attempt_id, payload_json, created_at)
     VALUES (@jobId, (SELECT coalesce(max(job_seq), 0) + 1 FROM events WHERE job_id = @jobId),
       @type, @schemaVersion, @attemptId, @payload, @at)
     RETURNING ${COLUMNS}`,
  );
  const all = db.prepare(`SELECT ${COLUMNS} FROM events WHERE seq > ? ORDER BY seq LIMIT ?`);
  const ofJob = db.prepare(
    `SELECT ${COLUMNS} FROM events WHERE job_id = ? AND seq > ? ORDER BY job_seq LIMIT ?`,
  );
  const last = db
    .prepare<[string], number>(
      'SELECT coalesce((SELECT seq FROM events WHERE job_id = ? ORDER BY job_seq DESC LIMIT 1), 0)',
    )
    .pluck();
  const toEvent = (row: unknown) => decode(EventEnvelope, row, 'events');

  return {
    append({ payload, ...event }) {
      requireTx(db, 'events.append');
      return toEvent(
        insert.get({ ...event, payload: JSON.stringify(payload), schemaVersion: SCHEMA_VERSION }),
      );
    },
    listAfter: ({ seq, jobId, limit }) =>
      (jobId === undefined ? all.all(seq, limit) : ofJob.all(jobId, seq, limit)).map(toEvent),
    lastSeq: (jobId) => last.get(jobId) ?? 0,
  };
}
