import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { NewJob } from '@reviewloop/core/ports';
import Database from 'better-sqlite3';
import { onTestFinished } from 'vitest';
import { SequentialIds } from '../../../tests/support/ids.js';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { openTestStorage } from './helpers.js';

export const TREE = 'a'.repeat(40);
export const CONFIG = '{"config":{}}';
export const CONFIG_HASH = createHash('sha256').update(CONFIG).digest('hex');

/** A database with one repository, one configuration and one queued job. */
export function setup() {
  const dataDir = makeTmpDir();
  const storage = openTestStorage(dataDir);
  const { next } = new SequentialIds();
  const repositoryId = next('repository');
  storage.repositories.insert({
    id: repositoryId,
    rootPath: '/src/app',
    gitCommonDir: '/src/app/.git',
    createdAt: 1,
  });
  storage.jobConfigs.put({ hash: CONFIG_HASH, profile: 'standard', json: CONFIG, createdAt: 1 });
  const newJob = (change: Partial<NewJob> = {}): NewJob => ({
    id: next('job'),
    repositoryId,
    configHash: CONFIG_HASH,
    sourceRef: 'refs/heads/feature',
    baseRef: 'refs/heads/main',
    limits: { maxIterations: 5 },
    createdAt: 10,
    ...change,
  });
  return {
    storage,
    next,
    repositoryId,
    newJob,
    job: storage.jobs.insert(newJob()),
    dataDir,
    /** A second connection, as another process would have. */
    other: () => openTestStorage(dataDir),
    /** Direct access, to create damage that the API would not allow. */
    sql: (text: string) => {
      const db = new Database(join(dataDir, 'reviewloop.db'));
      onTestFinished(() => {
        db.close();
      });
      return db.prepare(text).run();
    },
  };
}
