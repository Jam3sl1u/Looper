import { RepositoryRecord, type RepositoryRepository, StorageError } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decodeOptional } from '../rows.js';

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
