import { statSync } from 'node:fs';
import { StorageError, type StorageErrorCode } from '../src/index.js';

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
