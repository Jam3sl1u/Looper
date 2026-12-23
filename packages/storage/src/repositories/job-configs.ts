import { createHash } from 'node:crypto';
import type { Db } from '../db.js';
import { StorageError } from '../error.js';

/** A frozen configuration. `json` is the exact text that `hash` covers. */
export interface JobConfigRecord {
  readonly hash: string;
  readonly profile: string;
  readonly json: string;
  readonly createdAt: number;
}

export interface JobConfigRepository {
  /** Storing the same configuration again changes nothing. */
  put(record: JobConfigRecord): void;
  /** Checks the hash, so the returned text is what the job was started with. */
  get(hash: string): JobConfigRecord | undefined;
}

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
