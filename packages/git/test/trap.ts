import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';

/** A program that leaves a trace when it runs. */
export function trap(): { command: string; sprung: () => boolean } {
  const dir = makeTmpDir();
  const [command, trace] = [join(dir, 'trap'), join(dir, 'trace')];
  writeFileSync(command, `#!/bin/sh\ntouch '${trace}'\ncat\n`);
  chmodSync(command, 0o755);
  return { command, sprung: () => existsSync(trace) };
}
