import Database from 'better-sqlite3';
import { join } from 'node:path';
import { ensurePrivateDir, ensurePrivateFile } from './files.js';

export interface InstanceLock {
  release(): void;
}

/**
 * Makes sure that one engine at a time uses a data directory. Returns null if another one does.
 *
 * SQLite holds the lock for us, with a file that has no other use. The system frees it when the
 * process ends, however it ends, so there is no stale lock to judge by a process number.
 */
export function acquireInstanceLock(dataDir: string): InstanceLock | null {
  ensurePrivateDir(dataDir);
  const path = join(dataDir, 'engine.lock');
  ensurePrivateFile(path);
  const db = new Database(path, { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (error instanceof Database.SqliteError && error.code.startsWith('SQLITE_BUSY')) return null;
    throw error;
  }
  return {
    // Also keeps the connection from being collected, which would free the lock.
    release: () => {
      db.close();
    },
  };
}
