import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmpDir } from '../support/tmp-dir.js';

/** A repository with one committed file, removed when the test ends. */
export function makeGreetingRepo(): string {
  const dir = makeTmpDir();
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], {
      cwd: dir,
      stdio: 'pipe',
    });
  git('init', '--quiet');
  writeFileSync(join(dir, 'greeting.txt'), 'Hello world\n');
  git('add', '.');
  git('commit', '--quiet', '--no-gpg-sign', '--message', 'greeting');
  return dir;
}
