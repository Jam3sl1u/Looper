import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { codeOf, modeOf, openTestStorage } from './helpers.js';

function setup() {
  const dataDir = makeTmpDir();
  const storage = openTestStorage(dataDir);
  return {
    storage,
    artifacts: storage.artifacts,
    fileOf: (hash: string) => join(dataDir, 'artifacts', hash.slice(0, 2), hash),
    tmpDir: join(dataDir, 'artifacts', 'tmp'),
  };
}
const draft = { kind: 'diff', truncated: false, redacted: true, createdAt: 5 };

describe('artifacts', () => {
  it('returns text and binary content exactly', () => {
    const { artifacts, fileOf, tmpDir } = setup();
    for (const content of ['diff --git ü\n', new Uint8Array([0, 255, 10, 0]), '']) {
      const hash = artifacts.put({ ...draft, content });
      expect(artifacts.get(hash)).toEqual(Buffer.from(content));
      expect(artifacts.info(hash)).toEqual({
        ...draft,
        sha256: hash,
        bytes: Buffer.from(content).length,
      });
      expect(modeOf(fileOf(hash))).toBe('600');
    }
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('keeps the cautious description when the same bytes are stored twice', () => {
    const { artifacts } = setup();
    const hash = artifacts.put({ ...draft, content: 'x' });
    expect(artifacts.put({ ...draft, content: 'x', truncated: true, redacted: false })).toBe(hash);
    expect(artifacts.put({ ...draft, content: 'x' })).toBe(hash);
    expect(artifacts.info(hash)).toMatchObject({ truncated: true, redacted: false });
  });

  it('detects a modified file, and storing the content again repairs it', () => {
    const { artifacts, fileOf } = setup();
    const hash = artifacts.put({ ...draft, content: 'original' });
    writeFileSync(fileOf(hash), 'tampered');
    expect(codeOf(() => artifacts.get(hash))).toBe('ARTIFACT_CORRUPT');
    artifacts.put({ ...draft, content: 'original' });
    expect(artifacts.get(hash).toString()).toBe('original');
  });

  it('reports a missing file, an unknown hash and something that is not a hash', () => {
    const { artifacts, fileOf } = setup();
    const hash = artifacts.put({ ...draft, content: 'x' });
    rmSync(fileOf(hash));
    for (const name of [hash, 'a'.repeat(64), '../../reviewloop.db', '']) {
      expect(
        codeOf(() => artifacts.get(name)),
        name,
      ).toBe('ARTIFACT_MISSING');
    }
  });

  it('leaves at most an unused file when the transaction fails', () => {
    const { storage, artifacts, fileOf } = setup();
    let hash = '';
    expect(() => {
      storage.tx(() => {
        hash = artifacts.put({ ...draft, content: 'x' });
        throw new Error('stop');
      });
    }).toThrow('stop');
    expect(existsSync(fileOf(hash))).toBe(true);
    expect(artifacts.info(hash)).toBeUndefined();
    expect(codeOf(() => artifacts.get(hash))).toBe('ARTIFACT_MISSING');
  });
});
