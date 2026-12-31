import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { photograph } from '../support/photograph.js';
import { canRunChecks, makeSlice } from '../support/slice.js';

describe.skipIf(!canRunChecks)('S10: the checkout of the user', () => {
  it('is byte-identical after a job that changed files, and nothing of it leaks in', async () => {
    const slice = makeSlice({
      base: { 'src/app.ts': 'base\n', '.gitignore': 'build/\n' },
      files: { 'src/app.ts': 'BUG leak\n', 'src/other.ts': 'fine\n' },
    });
    const { repo } = slice;
    repo.write({ 'src/other.ts': 'stashed\n' });
    repo.git('stash', 'push', '--quiet');
    repo.write({ 'src/app.ts': 'staged\n' });
    repo.git('add', 'src/app.ts');
    repo.write({
      'src/app.ts': 'BREAK changed again\n',
      'src/untracked.ts': 'BUG mine\n',
      'build/out': 'ignored\n',
      '.git/hooks/post-checkout': '#!/bin/sh\ntouch ran\n',
    });
    chmodSync(join(repo.path, '.git/hooks/post-checkout'), 0o755);
    const before = photograph(repo.path);

    const { job } = await slice.start();
    expect(job).toMatchObject({ state: 'READY_TO_MERGE', iteration: 1 });
    // Only what was committed was reviewed and checked.
    expect(job.findings.map((f) => f.title)).toEqual(['leak']);
    expect(repo.git('ls-tree', '-r', '--name-only', job.branch ?? '').split('\n')).toEqual([
      '.gitignore',
      'src/app.ts',
      'src/other.ts',
    ]);

    const after = photograph(repo.path);
    const branch = `heads/${job.branch ?? ''}`;
    const isOurs = (name: string): boolean =>
      /^\.git\/(objects|worktrees\/job_\w+)\//.test(name) ||
      [`.git/refs/${branch}`, `.git/logs/refs/${branch}`].includes(name);
    expect(after).toMatchObject(before);
    expect(Object.keys(after).filter((name) => !(name in before) && !isOurs(name))).toEqual([]);
    expect(existsSync(join(job.worktreePath ?? '', 'ran'))).toBe(false);
  });
});
