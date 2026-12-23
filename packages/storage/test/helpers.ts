import { statSync } from 'node:fs';
import { onTestFinished } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { openStorage, type Storage, StorageError, type StorageErrorCode } from '../src/index.js';

export function openTestStorage(dataDir = makeTmpDir()): Storage {
  const storage = openStorage({ dataDir, now: () => 1 });
  onTestFinished(() => {
    storage.close();
  });
  return storage;
}

export function codeOf(run: () => unknown): StorageErrorCode | 'no error' {
  try {
    run();
    return 'no error';
  } catch (error) {
    if (error instanceof StorageError) return error.code;
    throw error;
  }
}

export const modeOf = (path: string): string => (statSync(path).mode & 0o777).toString(8);
