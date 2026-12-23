import { createHash } from 'node:crypto';
import { closeSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Db, runTx } from './db.js';
import { StorageError } from '@reviewloop/core/ports';
import { ensurePrivateDir, PRIVATE_FILE } from './files.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}
interface AppliedRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

function readMigrations(dir: string): Migration[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file, index) => {
      const version = Number(/^(\d{4})_[a-z0-9_]+\.sql$/.exec(file)?.[1]);
      if (version !== index + 1) {
        throw new StorageError('MIGRATION_FAILED', `migration files are not contiguous at ${file}`);
      }
      const sql = readFileSync(join(dir, file), 'utf8');
      return { version, name: file, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
}

function readApplied(db: Db): AppliedRow[] {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!exists) return [];
  return db
    .prepare<[], AppliedRow>(
      'SELECT version, name, checksum FROM schema_migrations ORDER BY version',
    )
    .all();
}

/** Migrations still to apply. Refuses a database that does not match the files. */
function pending(db: Db, migrations: readonly Migration[]): Migration[] {
  const applied = readApplied(db);
  const newest = applied.at(-1)?.version ?? 0;
  if (newest > migrations.length) {
    throw new StorageError(
      'SCHEMA_TOO_NEW',
      `the database has schema ${newest}, this version of ReviewLoop knows ${migrations.length}`,
    );
  }
  applied.forEach((row, index) => {
    const file = migrations[index];
    if (file?.version !== row.version || file.checksum !== row.checksum) {
      throw new StorageError('MIGRATION_CHANGED', `migration ${row.name} was changed after use`);
    }
  });
  return migrations.slice(applied.length);
}

function backUp(db: Db, dir: string, version: number, now: number): void {
  ensurePrivateDir(dir);
  const path = join(dir, `reviewloop-v${version}-${now}.db`);
  // VACUUM INTO accepts an empty file and keeps its mode.
  closeSync(openSync(path, 'wx', PRIVATE_FILE));
  db.prepare('VACUUM INTO ?').run(path);
}

function apply(db: Db, migration: Migration, now: number): void {
  runTx(db, () => {
    // Another process may have applied it since we looked. We hold the write lock now.
    if (readApplied(db).some((row) => row.version === migration.version)) return;
    db.exec(migration.sql);
    const broken = db.pragma('foreign_key_check') as unknown[];
    if (broken.length > 0) throw new Error(`${broken.length} rows with a broken foreign key`);
    db.prepare(
      'INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)',
    ).run(migration.version, migration.name, migration.checksum, now);
  });
}

/** Brings the schema up to date. Foreign keys must be off. */
export function migrate(
  db: Db,
  options: { backupDir: string; now: () => number; migrationsDir?: string | undefined },
): void {
  const migrations = readMigrations(options.migrationsDir ?? MIGRATIONS_DIR);
  const todo = pending(db, migrations);
  const current = migrations.length - todo.length;
  if (todo.length > 0 && current > 0) backUp(db, options.backupDir, current, options.now());
  for (const migration of todo) {
    try {
      apply(db, migration, options.now());
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new StorageError('MIGRATION_FAILED', `${migration.name}: ${reason}`, { cause: error });
    }
  }
}
