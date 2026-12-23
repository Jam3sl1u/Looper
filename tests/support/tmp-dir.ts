import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

/** A new directory, removed when the current test ends. The path is canonical. */
export function makeTmpDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'reviewloop-')));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
