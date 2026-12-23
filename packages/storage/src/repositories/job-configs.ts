import { createHash } from 'node:crypto';
import {
  type JobConfigRecord,
  type JobConfigRepository,
  StorageError,
} from '@reviewloop/core/ports';
import type { Db } from '../db.js';

export function createJobConfigRepository(db: Db): JobConfigRepository {
  const insert = db.prepare(
    `INSERT INTO job_configs (hash, profile, config_json, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (hash) DO NOTHING`,
  );
  const select = db.prepare<[string], JobConfigRecord>(
    `SELECT hash, profile, config_json AS json, created_at AS createdAt
     FROM job_configs WHERE hash = ?`,
  );
  const verify = ({ hash, json }: JobConfigRecord): void => {
    if (createHash('sha256').update(json).digest('hex') !== hash) {
      throw new StorageError('ROW_INVALID', 'the configuration does not match its hash');
    }
  };
  return {
    put(record) {
      verify(record);
      insert.run(record.hash, record.profile, record.json, record.createdAt);
    },
    get(hash) {
      const record = select.get(hash);
      if (record) verify(record);
      return record;
    },
  };
}
