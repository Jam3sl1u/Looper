import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { type Db, openDatabase } from '../src/db.js';
import { openStorage } from '../src/index.js';
import { migrate } from '../src/migrate.js';
import { codeOf, modeOf } from './helpers.js';

const BASE = `CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL
) STRICT;
CREATE TABLE parent (id INTEGER PRIMARY KEY) STRICT;
CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id)) STRICT;
`;

function setup() {
  const dir = makeTmpDir();
  const migrationsDir = join(dir, 'migrations');
  const backupDir = join(dir, 'backups');
  mkdirSync(migrationsDir);
  const open = (path = join(dir, 'test.db')): Db => {
    const db = openDatabase(path);
    onTestFinished(() => {
      db.close();
    });
    return db;
  };
  const db = open();
  const file = (name: string, sql: string) => {
    writeFileSync(join(migrationsDir, name), sql);
  };
  file('0001_init.sql', BASE);
  return {
    db,
    open,
    file,
    backupDir,
    run: (on = db) => {
      migrate(on, { migrationsDir, backupDir, now: () => 42 });
    },
    applied: (on = db) =>
      on.prepare('SELECT version FROM schema_migrations ORDER BY version').pluck().all(),
    tables: () =>
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all(),
  };
}

describe('migrate', () => {
  it('applies everything to a fresh database, once, without a backup', () => {
    const t = setup();
    t.file('0002_more.sql', 'CREATE TABLE more (id INTEGER) STRICT;');
    t.run();
    t.run();
    expect(t.applied()).toEqual([1, 2]);
    expect(existsSync(t.backupDir)).toBe(false);
  });

  it('backs up an existing database before changing it', () => {
    const t = setup();
    t.run();
    t.db.exec('INSERT INTO parent VALUES (7)');
    t.file('0002_drop.sql', 'DELETE FROM parent;');
    t.run();
    expect(t.db.prepare('SELECT count(*) FROM parent').pluck().get()).toBe(0);

    expect(readdirSync(t.backupDir)).toEqual(['reviewloop-v1-42.db']);
    const path = join(t.backupDir, 'reviewloop-v1-42.db');
    expect(modeOf(path)).toBe('600');
    const backup = t.open(path);
    expect(backup.prepare('SELECT id FROM parent').pluck().all()).toEqual([7]);
    expect(t.applied(backup)).toEqual([1]);
  });

  it('refuses a changed file and writes nothing', () => {
    const t = setup();
    t.run();
    t.file('0001_init.sql', `${BASE}-- edited\n`);
    t.file('0002_more.sql', 'CREATE TABLE more (id INTEGER) STRICT;');
    expect(codeOf(t.run)).toBe('MIGRATION_CHANGED');
    expect(t.tables()).not.toContain('more');
    expect(existsSync(t.backupDir)).toBe(false);
  });

  it('refuses a database from a newer version', () => {
    const t = setup();
    t.run();
    t.db.exec("INSERT INTO schema_migrations VALUES (2, '0002_future.sql', 'x', 1)");
    expect(codeOf(t.run)).toBe('SCHEMA_TOO_NEW');
  });

  it('rolls back the failing migration and keeps the ones before it', () => {
    const t = setup();
    t.file('0002_ok.sql', 'CREATE TABLE fine (id INTEGER) STRICT;');
    t.file(
      '0003_bad.sql',
      'CREATE TABLE half (id INTEGER) STRICT; INSERT INTO missing VALUES (1);',
    );
    expect(() => {
      t.run();
    }).toThrow(/0003_bad\.sql: no such table: missing/);
    expect(t.applied()).toEqual([1, 2]);
    expect(t.tables()).toContain('fine');
    expect(t.tables()).not.toContain('half');
  });

  it('rejects a migration that breaks a foreign key', () => {
    const t = setup();
    t.file('0002_orphan.sql', 'INSERT INTO child VALUES (1, 99);');
    expect(codeOf(t.run)).toBe('MIGRATION_FAILED');
    expect(t.db.prepare('SELECT count(*) FROM child').pluck().get()).toBe(0);
  });

  it.each(['0003_gap.sql', '2_short.sql'])('rejects the file name %s', (name) => {
    const t = setup();
    t.file(name, '');
    expect(codeOf(t.run)).toBe('MIGRATION_FAILED');
  });
});

describe('openStorage', () => {
  const open = (dataDir: string) => {
    const storage = openStorage({ dataDir, now: () => 1 });
    onTestFinished(() => {
      storage.close();
    });
    return storage;
  };

  it('keeps its files private, also when they were not', () => {
    const dataDir = join(makeTmpDir(), 'a', 'data');
    open(dataDir).close();
    chmodSync(dataDir, 0o755);
    chmodSync(join(dataDir, 'reviewloop.db'), 0o644);
    open(dataDir);
    expect(modeOf(dataDir)).toBe('700');
    for (const file of readdirSync(dataDir)) expect(modeOf(join(dataDir, file)), file).toBe('600');
    expect(readdirSync(dataDir).sort()).toEqual([
      'reviewloop.db',
      'reviewloop.db-shm',
      'reviewloop.db-wal',
    ]);
  });

  it('fails on a file that is not a database', () => {
    const dataDir = makeTmpDir();
    writeFileSync(join(dataDir, 'reviewloop.db'), 'not a database, but long enough to look at');
    expect(() => open(dataDir)).toThrow(/not a database/);
  });
});
