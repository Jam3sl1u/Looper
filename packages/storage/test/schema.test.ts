import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ApplyStatus,
  ApprovalKind,
  ApprovalStatus,
  AttemptStatus,
  CheckOutcome,
  CheckpointValidation,
  FindingRelation,
  FindingStatus,
  JobState,
  OutboxStatus,
  QuestionStatus,
  ReviewKind,
  Severity,
  SUSPENDED_STATES,
  ValidationRunKind,
} from '@reviewloop/contracts';
import { expect, it, onTestFinished } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { type Db, enforceForeignKeys, openDatabase } from '../src/db.js';
import { migrate, MIGRATIONS_DIR } from '../src/migrate.js';

function openSchema(): Db {
  const dir = makeTmpDir();
  const db = openDatabase(join(dir, 'test.db'));
  onTestFinished(() => {
    db.close();
  });
  migrate(db, { backupDir: dir, now: () => 1 });
  enforceForeignKeys(db);
  return db;
}

it('is the schema in the design document', () => {
  const design = readFileSync(
    new URL('../../../docs/TECHNICAL_DESIGN.md', import.meta.url),
    'utf8',
  );
  const documented = /```sql\n([\s\S]*?)```/.exec(design)?.[1];
  expect(readFileSync(join(MIGRATIONS_DIR, '0001_init.sql'), 'utf8')).toBe(documented);
});

it('allows exactly the values that the contracts define', () => {
  const expected: Record<string, readonly string[]> = {
    'jobs.state': JobState.options,
    'stage_attempts.status': AttemptStatus.options,
    'reviews.kind': ReviewKind.options,
    'findings.status': FindingStatus.options,
    'findings.severity': Severity.options,
    'finding_links.relation': FindingRelation.options,
    'checkpoints.validation': CheckpointValidation.options,
    'validation_runs.kind': ValidationRunKind.options,
    'check_results.outcome': CheckOutcome.options,
    'questions.status': QuestionStatus.options,
    'approvals.kind': ApprovalKind.options,
    'approvals.status': ApprovalStatus.options,
    'apply_operations.status': ApplyStatus.options,
    'outbox.status': OutboxStatus.options,
  };
  const tables = openSchema()
    .prepare<[], { name: string; sql: string }>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL",
    )
    .all();
  const values = (list = '') => [...list.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort();
  const found = tables.flatMap(({ name, sql }) =>
    [...sql.matchAll(/CHECK \((\w+) IN \(([^)]*)\)\)/g)].map(
      (m) => [`${name}.${m[1] ?? ''}`, values(m[2])] as const,
    ),
  );
  expect(Object.fromEntries(found)).toEqual(
    Object.fromEntries(Object.entries(expected).map(([k, v]) => [k, [...v].sort()])),
  );
  const jobs = tables.find((t) => t.name === 'jobs')?.sql ?? '';
  expect(values(/state NOT IN \(([^)]*)\)/.exec(jobs)?.[1])).toEqual([...SUSPENDED_STATES].sort());
});

it('uses strict tables, and every reference names a real column', () => {
  const db = openSchema();
  const tables = db
    .prepare<[], { name: string; strict: number }>(
      "SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND name NOT LIKE 'sqlite_%'",
    )
    .all();
  expect(tables).toHaveLength(30);
  expect(tables.filter((t) => t.strict !== 1)).toEqual([]);
  for (const { name } of tables) {
    // Preparing a delete makes SQLite resolve all references to and from the table.
    expect(() => db.prepare(`DELETE FROM ${name}`), name).not.toThrow();
  }
});
