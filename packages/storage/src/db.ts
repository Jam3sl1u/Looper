import Database from 'better-sqlite3';
import { StorageError } from '@reviewloop/core/ports';
import { ensurePrivateFile } from './files.js';

export type Db = Database.Database;

function setPragma(db: Db, name: string, value: string | number, expected = value): void {
  db.pragma(`${name} = ${value}`);
  const actual: unknown = db.pragma(name, { simple: true });
  if (actual !== expected) {
    throw new StorageError('PRAGMA_REJECTED', `SQLite did not accept ${name} = ${value}`);
  }
}

/** Foreign keys are off, as migrations need. Call `enforceForeignKeys` after them. */
export function openDatabase(path: string): Db {
  // The WAL and shared-memory files take their mode from this file, so it must exist first.
  ensurePrivateFile(path);
  const db = new Database(path);
  try {
    setPragma(db, 'busy_timeout', 5000);
    setPragma(db, 'journal_mode', 'wal');
    setPragma(db, 'synchronous', 'FULL', 2);
    setPragma(db, 'foreign_keys', 'OFF', 0);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function enforceForeignKeys(db: Db): void {
  setPragma(db, 'foreign_keys', 'ON', 1);
}

/**
 * Runs `fn` in one transaction that holds the write lock from the start. An error rolls everything
 * back. A nested call becomes a savepoint. An async `fn` is rejected.
 */
export function runTx<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}
