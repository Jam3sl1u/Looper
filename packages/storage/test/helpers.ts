import { statSync } from 'node:fs';
import { onTestFinished } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { StorageError, type StorageErrorCode } from '@reviewloop/core/ports';
import { openStorage, type Storage } from '../src/index.js';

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
