import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { ConfigError } from './error.js';
import { MAX_CONFIG_BYTES, parseFile } from './parse.js';

/** `config/` at the root of this repository. A packed install passes its own directory. */
export const BUILTIN_DIR = fileURLToPath(new URL('../../../config', import.meta.url));
/** Holds `prompts/`. */
export const BUILTIN_PROMPT_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Reads a small file. A missing file gives `undefined`; an unreadable one is an error. */
export function readSmallFile(path: string): Buffer | undefined {
  const fail = (code: 'FILE_UNREADABLE' | 'FILE_TOO_LARGE', message: string) =>
    new ConfigError(code, [{ source: path, path: '', line: null, message }]);

  try {
    const file = openSync(path, 'r');
    try {
      const stat = fstatSync(file);
      if (!stat.isFile()) throw fail('FILE_UNREADABLE', 'is not a regular file');
      if (stat.size > MAX_CONFIG_BYTES) {
        throw fail('FILE_TOO_LARGE', `is larger than ${MAX_CONFIG_BYTES / 1024} KiB`);
      }
      return readFileSync(file);
    } finally {
      closeSync(file);
    }
  } catch (error) {
    if (isMissing(error)) return undefined;
    if (error instanceof ConfigError) throw error;
    throw fail('FILE_UNREADABLE', 'cannot be read');
  }
}

/** Reads and validates a file. A missing file gives `undefined`. */
export function readConfigFile<T>(schema: z.ZodType<T>, path: string): T | undefined {
  const text = readSmallFile(path)?.toString('utf8');
  return text === undefined ? undefined : parseFile(schema, text, path);
}

export function readRequiredConfigFile<T>(schema: z.ZodType<T>, path: string): T {
  const value = readConfigFile(schema, path);
  if (value !== undefined) return value;
  throw new ConfigError('FILE_UNREADABLE', [
    { source: path, path: '', line: null, message: 'does not exist' },
  ]);
}
