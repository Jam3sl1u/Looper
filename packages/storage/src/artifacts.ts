import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Sha256 } from '@reviewloop/contracts';
import type { Db } from './db.js';
import { StorageError } from './error.js';
import { ensurePrivateDir, PRIVATE_FILE } from './files.js';

export interface NewArtifact {
  readonly content: string | Uint8Array;
  /** What it is, such as "diff" or "check-log". */
  readonly kind: string;
  /** The content was cut to fit a size limit. */
  readonly truncated: boolean;
  /** The content went through redaction. State this honestly: it decides what may be exported. */
  readonly redacted: boolean;
  readonly createdAt: number;
}
export interface ArtifactInfo {
  readonly sha256: string;
  readonly kind: string;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly redacted: boolean;
  readonly createdAt: number;
}

export interface ArtifactStore {
  /** Stores content under its hash and returns the hash. Storing it again is harmless. */
  put(artifact: NewArtifact): string;
  /** Reads content and verifies its hash. */
  get(sha256: string): Buffer;
  info(sha256: string): ArtifactInfo | undefined;
}

const hashOf = (content: Uint8Array): string => createHash('sha256').update(content).digest('hex');

function flushDir(path: string): void {
  const dir = openSync(path, 'r');
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}

export function createArtifactStore(db: Db, root: string): ArtifactStore {
  const tmp = join(root, 'tmp');
  ensurePrivateDir(root);
  ensurePrivateDir(tmp);

  // Two callers may describe the same bytes differently. Keep the cautious description.
  const upsert = db.prepare(`
    INSERT INTO artifacts (sha256, kind, bytes, truncated, redacted, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (sha256) DO UPDATE SET
      truncated = max(truncated, excluded.truncated),
      redacted = min(redacted, excluded.redacted)`);
  const select = db.prepare<
    [string],
    Omit<ArtifactInfo, 'truncated' | 'redacted'> & { truncated: number; redacted: number }
  >(
    `SELECT sha256, kind, bytes, truncated, redacted, created_at AS createdAt
     FROM artifacts WHERE sha256 = ?`,
  );

  /** Checked before it becomes a path. */
  const dirOf = (sha256: string): string => {
    if (!Sha256.safeParse(sha256).success) {
      throw new StorageError('ARTIFACT_MISSING', 'not an artifact hash');
    }
    return join(root, sha256.slice(0, 2));
  };

  const info = (sha256: string): ArtifactInfo | undefined => {
    const row = select.get(sha256);
    return row && { ...row, truncated: row.truncated === 1, redacted: row.redacted === 1 };
  };

  return {
    info,

    put({ content, kind, truncated, redacted, createdAt }) {
      const bytes = Buffer.from(content);
      const sha256 = hashOf(bytes);
      const dir = dirOf(sha256);
      ensurePrivateDir(dir);

      // File first, row second: a crash can leave an unused file, never a row without its file.
      const draft = join(tmp, randomUUID());
      try {
        writeFileSync(draft, bytes, { mode: PRIVATE_FILE, flag: 'wx', flush: true });
        renameSync(draft, join(dir, sha256));
      } finally {
        rmSync(draft, { force: true });
      }
      flushDir(dir);
      flushDir(root);
      upsert.run(sha256, kind, bytes.length, Number(truncated), Number(redacted), createdAt);
      return sha256;
    },

    get(sha256) {
      const path = join(dirOf(sha256), sha256);
      if (!info(sha256)) throw new StorageError('ARTIFACT_MISSING', `no artifact ${sha256}`);
      let content: Buffer;
      try {
        content = readFileSync(path);
      } catch (error) {
        throw new StorageError('ARTIFACT_MISSING', `cannot read artifact ${sha256}`, {
          cause: error,
        });
      }
      if (hashOf(content) !== sha256) {
        throw new StorageError('ARTIFACT_CORRUPT', `artifact ${sha256} was modified`);
      }
      return content;
    },
  };
}
