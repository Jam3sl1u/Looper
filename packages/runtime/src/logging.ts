import type { Redactor } from '@reviewloop/security';
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 10 * 1024 * 1024;
const FILES = 5;
const MAX_TEXT = 2000;

export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;

/** What happened, for finding out later why. Never give it prompts, answers, output or code. */
export interface Logger {
  readonly info: (event: string, fields?: LogFields) => void;
  readonly error: (event: string, error: unknown, fields?: LogFields) => void;
}

/** Writes one JSON object per line to `reviewloop.log`, and keeps a few older files. */
export function createLogger(options: {
  readonly logDir: string;
  readonly redactor: Redactor;
  readonly now: () => number;
  readonly maxBytes?: number;
}): Logger {
  const { logDir, redactor, now, maxBytes = MAX_BYTES } = options;
  const path = join(logDir, 'reviewloop.log');
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  chmodSync(logDir, 0o700);

  function rotate(): void {
    for (let n = FILES - 1; n >= 1; n -= 1) {
      const from = n === 1 ? path : `${path}.${n - 1}`;
      if (existsSync(from)) renameSync(from, `${path}.${n}`);
    }
  }

  function write(level: string, event: string, fields: LogFields): void {
    // Each text for itself, so that the line stays valid JSON.
    const clean = (_: string, value: unknown): unknown =>
      typeof value === 'string' ? redactor.redact(value).slice(0, MAX_TEXT) : value;
    const at = new Date(now()).toISOString();
    const line = `${JSON.stringify({ at, level, event, pid: process.pid, ...fields }, clean)}\n`;
    try {
      const size = existsSync(path) ? statSync(path).size : 0;
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate();
      appendFileSync(path, line, { mode: 0o600 });
    } catch {
      // A full disk must not end a job that could go on.
    }
  }

  return {
    info: (event, fields = {}) => {
      write('info', event, fields);
    },
    error: (event, error, fields = {}) => {
      const [name, message] =
        error instanceof Error ? [error.name, error.message] : ['unknown', 'unknown error'];
      write('error', event, { ...fields, name, message });
    },
  };
}
