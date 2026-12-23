import { join } from 'node:path';
import { type ArtifactStore, createArtifactStore } from './artifacts.js';
import { enforceForeignKeys, openDatabase, runTx } from './db.js';
import { ensurePrivateDir } from './files.js';
import { migrate } from './migrate.js';
import { createAttemptRepository, type AttemptRepository } from './repositories/attempts.js';
import { createEventRepository, type EventRepository } from './repositories/events.js';
import { createIterationRepository, type IterationRepository } from './repositories/iterations.js';
import { createJobConfigRepository, type JobConfigRepository } from './repositories/job-configs.js';
import { createJobRepository, type JobRepository } from './repositories/jobs.js';
import { createLeaseRepository, type LeaseRepository } from './repositories/leases.js';
import { createOutboxRepository, type OutboxRepository } from './repositories/outbox.js';
import {
  createRepositoryRepository,
  type RepositoryRepository,
} from './repositories/repositories.js';

export interface StorageOptions {
  /** ReviewLoop's own data directory. Its mode is set to 0700. */
  readonly dataDir: string;
  readonly now: () => number;
}

export interface Storage {
  /**
   * Runs `fn` in one write transaction. An error rolls everything back, and nested calls become
   * savepoints. `fn` must be synchronous.
   */
  tx<T>(fn: () => T): T;
  readonly artifacts: ArtifactStore;
  readonly repositories: RepositoryRepository;
  readonly jobConfigs: JobConfigRepository;
  readonly jobs: JobRepository;
  readonly leases: LeaseRepository;
  readonly iterations: IterationRepository;
  readonly attempts: AttemptRepository;
  readonly events: EventRepository;
  readonly outbox: OutboxRepository;
  close(): void;
}

export function openStorage({ dataDir, now }: StorageOptions): Storage {
  ensurePrivateDir(dataDir);
  const db = openDatabase(join(dataDir, 'reviewloop.db'));
  try {
    migrate(db, { backupDir: join(dataDir, 'backups'), now });
    enforceForeignKeys(db);
    return {
      tx: (fn) => runTx(db, fn),
      artifacts: createArtifactStore(db, join(dataDir, 'artifacts')),
      repositories: createRepositoryRepository(db),
      jobConfigs: createJobConfigRepository(db),
      jobs: createJobRepository(db),
      leases: createLeaseRepository(db),
      iterations: createIterationRepository(db),
      attempts: createAttemptRepository(db),
      events: createEventRepository(db),
      outbox: createOutboxRepository(db),
      close: () => {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
