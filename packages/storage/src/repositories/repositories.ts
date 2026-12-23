import { idSchema, Timestamp } from '@reviewloop/contracts';
import { z } from 'zod';
import type { Db } from '../db.js';
import { StorageError } from '../error.js';
import { decodeOptional } from '../rows.js';

export const RepositoryRecord = z.strictObject({
  id: idSchema('repository'),
  /** Canonical path of the working tree root. */
  rootPath: z.string(),
  gitCommonDir: z.string(),
  /** When the user accepted that code is sent to the providers. */
  disclosureAcceptedAt: Timestamp.nullable(),
  /** When the user accepted reviews without any configured check. */
  noChecksAcceptedAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type RepositoryRecord = z.infer<typeof RepositoryRecord>;

export interface RepositoryRepository {
  insert(record: Pick<RepositoryRecord, 'id' | 'rootPath' | 'gitCommonDir' | 'createdAt'>): void;
  get(id: string): RepositoryRecord | undefined;
  findByRoot(rootPath: string): RepositoryRecord | undefined;
  acceptDisclosure(id: string, at: number): void;
  acceptNoChecks(id: string, at: number): void;
}

export function createRepositoryRepository(db: Db): RepositoryRepository {
  const insert = db.prepare(
    'INSERT INTO repositories (id, root_path, git_common_dir, created_at) VALUES (?, ?, ?, ?)',
  );
  const byId = db.prepare('SELECT * FROM repositories WHERE id = ?');
  const byRoot = db.prepare('SELECT * FROM repositories WHERE root_path = ?');
  const disclosure = db.prepare('UPDATE repositories SET disclosure_accepted_at = ? WHERE id = ?');
  const noChecks = db.prepare('UPDATE repositories SET no_checks_accepted_at = ? WHERE id = ?');
  const accept = (statement: typeof disclosure, id: string, at: number): void => {
    if (statement.run(at, id).changes === 0) {
      throw new StorageError('NOT_FOUND', `no repository ${id}`);
    }
  };
  return {
    insert: (r) => {
      insert.run(r.id, r.rootPath, r.gitCommonDir, r.createdAt);
    },
    get: (id) => decodeOptional(RepositoryRecord, byId.get(id), 'repositories'),
    findByRoot: (path) => decodeOptional(RepositoryRecord, byRoot.get(path), 'repositories'),
    acceptDisclosure: (id, at) => {
      accept(disclosure, id, at);
    },
    acceptNoChecks: (id, at) => {
      accept(noChecks, id, at);
    },
  };
}
