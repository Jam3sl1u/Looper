import type { Workspace } from '@reviewloop/core/ports';
import { join } from 'node:path';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { makeTmpRepo, type TmpRepo } from '../../../tests/support/tmp-repo.js';
import { createGitWorkspace } from '../src/index.js';

export const JOB = 'job_01JZZZZZZZZZZZZZZZZZZZZZZZ';
export const BRANCH = 'reviewloop/job-01JZZZZZZZZZZZZZZZZZZZZZZZ';
export const ATTEMPT = 'att_01JZZZZZZZZZZZZZZZZZZZZZZZ';

export interface GitWorld {
  readonly repo: TmpRepo;
  readonly source: string;
  readonly worktreesDir: string;
  readonly path: string;
  readonly workspace: Workspace;
  readonly prepare: () => Promise<{ path: string; branch: string }>;
  readonly checkpoint: (message?: string) => ReturnType<Workspace['checkpoint']>;
}

export function makeWorld(files: Record<string, string>): GitWorld {
  const repo = makeTmpRepo();
  const source = repo.commit('one', files);
  const worktreesDir = join(makeTmpDir(), 'worktrees');
  const workspace = createGitWorkspace({ env: process.env, worktreesDir });
  const path = join(worktreesDir, JOB);
  return {
    repo,
    source,
    worktreesDir,
    path,
    workspace,
    prepare: () => workspace.prepare({ jobId: JOB, rootPath: repo.path, sourceCommit: source }),
    checkpoint: (message = 'Iteration 1') =>
      workspace.checkpoint(path, { jobId: JOB, attemptId: ATTEMPT, message }),
  };
}
