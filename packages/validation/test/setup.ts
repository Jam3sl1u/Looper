import type { CheckCommand, CheckOutput } from '@reviewloop/core/ports';
import { createRedactor, createSandboxRunner } from '@reviewloop/security';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { makeTmpRepo } from '../../../tests/support/tmp-repo.js';
import { createCheckRunner } from '../src/index.js';

export const sandbox = createSandboxRunner();
// A missing sandbox fails these tests in CI, where it is always installed.
export const available = sandbox.check().ok || process.env['CI'] !== undefined;

/** A home with secrets, a repository of the user, and a worktree in ReviewLoop's own directory. */
export function makeCheckWorld(env: Record<string, string> = {}) {
  const home = realpathSync.native(makeTmpDir());
  const dataDir = join(home, 'data');
  const workspace = join(dataDir, 'worktrees', 'job_1');
  const repo = makeTmpRepo();
  repo.commit('one', { code: 'code\n' });
  repo.git('worktree', 'add', '--quiet', '-b', 'job', workspace);
  for (const file of ['.ssh/id_ed25519', '.netrc', '.claude/credentials', 'data/reviewloop.db']) {
    mkdirSync(join(home, file, '..'), { recursive: true });
    writeFileSync(join(home, file), 'TOP-SECRET');
  }
  const runner = createCheckRunner({
    env: { PATH: process.env['PATH'], HOME: home, LANG: 'C', ...env },
    home,
    sandbox,
    redactor: createRedactor(env),
    stateDir: join(dataDir, 'checks'),
    ownDirs: [dataDir],
    killAfterMs: 300,
  });
  const run = (
    argv: string | readonly string[],
    change: Partial<CheckCommand> = {},
    signal = new AbortController().signal,
  ): Promise<CheckOutput> =>
    runner.run(
      {
        kind: 'ITERATION',
        workspace,
        command: {
          name: 'test',
          argv: typeof argv === 'string' ? ['/bin/sh', '-c', argv] : argv,
          network: false,
          env: [],
          timeoutMs: 20_000,
          ...change,
        },
      },
      signal,
    );
  return { home, dataDir, workspace, repo, runner, run };
}
