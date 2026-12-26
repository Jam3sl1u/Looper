import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { acquireInstanceLock } from '../src/index.js';

it('one engine at a time has a data directory', () => {
  const [dir, other] = [makeTmpDir(), makeTmpDir()];
  const first = acquireInstanceLock(dir);
  expect(first).not.toBeNull();
  expect(acquireInstanceLock(dir)).toBeNull();
  const elsewhere = acquireInstanceLock(other);
  expect(elsewhere).not.toBeNull();
  elsewhere?.release();
  first?.release();
  const next = acquireInstanceLock(dir);
  expect(next).not.toBeNull();
  next?.release();
  expect(statSync(join(dir, 'engine.lock')).mode & 0o777).toBe(0o600);
});

it('a killed engine leaves no lock behind', async () => {
  const dir = makeTmpDir();
  acquireInstanceLock(dir)?.release();
  const script = join(dir, 'hold.cjs');
  const sqlite = createRequire(new URL('../src/lock.ts', import.meta.url)).resolve(
    'better-sqlite3',
  );
  writeFileSync(
    script,
    `const db = new (require(${JSON.stringify(sqlite)}))(${JSON.stringify(join(dir, 'engine.lock'))});
     db.exec('BEGIN EXCLUSIVE'); console.log('held'); setInterval(() => db.open, 1000);`,
  );
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(child.stdout, 'data');
  expect(acquireInstanceLock(dir)).toBeNull();
  child.kill('SIGKILL');
  await once(child, 'exit');
  const lock = acquireInstanceLock(dir);
  expect(lock).not.toBeNull();
  lock?.release();
});
