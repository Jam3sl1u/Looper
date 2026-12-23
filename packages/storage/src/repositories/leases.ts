import type { Db } from '../db.js';
import { StorageError } from '../error.js';
import { requireTx } from '../rows.js';

export interface Lease {
  readonly resource: string;
  readonly holder: string;
  /** Rises on every acquisition, so work done under an older lease can be recognized. */
  readonly epoch: number;
  readonly expiresAt: number;
}

export interface LeaseRepository {
  /** Returns undefined while someone holds the resource, the caller included. */
  acquire(request: {
    resource: string;
    holder: string;
    jobId: string | null;
    now: number;
    ttlMs: number;
  }): Lease | undefined;
  /** Extends a lease that is still valid, else fails with LEASE_LOST. */
  renew(lease: Lease, now: number, ttlMs: number): Lease;
  /** Does nothing if the lease was already lost. */
  release(lease: Lease): void;
  /** Call in the transaction of every write that the lease protects. */
  assertHeld(lease: Lease, now: number): void;
}

export function createLeaseRepository(db: Db): LeaseRepository {
  const acquire = db.prepare<unknown[], { epoch: number }>(
    `INSERT INTO leases (resource, holder, job_id, epoch, expires_at)
     VALUES (@resource, @holder, @jobId, 1, @expiresAt)
     ON CONFLICT (resource) DO UPDATE SET
       holder = excluded.holder, job_id = excluded.job_id,
       epoch = epoch + 1, expires_at = excluded.expires_at
     WHERE expires_at <= @now
     RETURNING epoch`,
  );
  const held = 'resource = @resource AND holder = @holder AND epoch = @epoch';
  const renew = db.prepare(
    `UPDATE leases SET expires_at = @expiresAt WHERE ${held} AND expires_at > @now`,
  );
  // Expired, not deleted: deleting the row would restart the epoch.
  const release = db.prepare(`UPDATE leases SET expires_at = 0, job_id = NULL WHERE ${held}`);
  const check = db.prepare(`SELECT 1 FROM leases WHERE ${held} AND expires_at > @now`);

  const lost = ({ resource }: Lease) =>
    new StorageError('LEASE_LOST', `the lease on ${resource} is no longer held`);
  const key = ({ resource, holder, epoch }: Lease) => ({ resource, holder, epoch });

  return {
    acquire({ resource, holder, jobId, now, ttlMs }) {
      const expiresAt = now + ttlMs;
      const row = acquire.get({ resource, holder, jobId, now, expiresAt });
      return row && { resource, holder, epoch: row.epoch, expiresAt };
    },
    renew(lease, now, ttlMs) {
      const expiresAt = now + ttlMs;
      if (renew.run({ ...key(lease), now, expiresAt }).changes === 0) throw lost(lease);
      return { ...lease, expiresAt };
    },
    release(lease) {
      release.run(key(lease));
    },
    assertHeld(lease, now) {
      requireTx(db, 'leases.assertHeld');
      if (check.get({ ...key(lease), now }) === undefined) throw lost(lease);
    },
  };
}
