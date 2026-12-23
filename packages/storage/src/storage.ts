import { join } from 'node:path';
import { enforceForeignKeys, openDatabase, runTx } from './db.js';
import { ensurePrivateDir } from './files.js';
import { migrate } from './migrate.js';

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
  close(): void;
}

export function openStorage({ dataDir, now }: StorageOptions): Storage {
  ensurePrivateDir(dataDir);
  const db = openDatabase(join(dataDir, 'reviewloop.db'));
  try {
    migrate(db, { backupDir: join(dataDir, 'backups'), now });
    enforceForeignKeys(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    tx: (fn) => runTx(db, fn),
    close: () => {
      db.close();
    },
  };
}
