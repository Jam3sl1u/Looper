import {
  PromptVersionRecord,
  type PromptVersionRepository,
  StorageError,
} from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode, decodeOptional } from '../rows.js';

export function createPromptVersionRepository(db: Db): PromptVersionRepository {
  const insert = db.prepare(
    `INSERT INTO prompt_versions (id, name, source, content_sha256, content, created_at)
     VALUES (@id, @name, @source, @contentSha256, @content, @createdAt)
     ON CONFLICT (name, content_sha256) DO NOTHING`,
  );
  const byId = db.prepare('SELECT * FROM prompt_versions WHERE id = ?');
  const byContent = db.prepare(
    'SELECT * FROM prompt_versions WHERE name = ? AND content_sha256 = ?',
  );
  return {
    put(record) {
      insert.run(record);
      const stored = decode(
        PromptVersionRecord,
        byContent.get(record.name, record.contentSha256),
        'prompt_versions',
      );
      if (stored.content !== record.content) {
        throw new StorageError('ROW_INVALID', 'the prompt does not match its hash');
      }
      return stored;
    },
    get: (id) => decodeOptional(PromptVersionRecord, byId.get(id), 'prompt_versions'),
    find: (name, sha256) =>
      decodeOptional(PromptVersionRecord, byContent.get(name, sha256), 'prompt_versions'),
  };
}
