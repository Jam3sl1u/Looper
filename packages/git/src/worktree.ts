import { WorkspaceError } from '@reviewloop/core/ports';
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Git } from './exec.js';
import { locateRepository } from './preflight.js';
import { loadRecord, removeRecord, saveRecord, type WorktreeRecord } from './record.js';
import { findCommit } from './refs.js';

/** `reviewloop/job-<ulid>`. The path of a worktree ends with the job's ID. */
const branchOf = (path: string): string => `reviewloop/${basename(path).replace('_', '-')}`;

const readLine = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
};

/** Where Git keeps the data of the worktree at a path, if it knows one. */
function findGitDir(commonDir: string, path: string): string | null {
  const all = join(commonDir, 'worktrees');
  if (!existsSync(all)) return null;
  const name = readdirSync(all).find(
    (n) => readLine(join(all, n, 'gitdir')) === join(path, '.git'),
  );
  return name === undefined ? null : join(all, name);
}

/**
 * Creates the worktree of a job, or finds the one that exists. The record is written before Git is
 * called. So whatever is found without a record was made by someone else and is left alone.
 */
export async function prepareWorktree(
  git: Git,
  path: string,
  request: { readonly rootPath: string; readonly sourceCommit: string },
): Promise<{ path: string; branch: string }> {
  const { rootPath, commonDir } = await locateRepository(git, request.rootPath);
  const { sourceCommit } = request;
  const branch = branchOf(path);
  const ref = `refs/heads/${branch}`;
  const wanted: WorktreeRecord = {
    version: 1,
    rootPath,
    commonDir,
    branch,
    sourceCommit,
    gitDir: null,
  };
  const ambiguous = (message: string): WorkspaceError =>
    new WorkspaceError('AMBIGUOUS_STATE', message);

  const known = loadRecord(path);
  const tip = await findCommit(git, rootPath, ref);
  if (known) {
    if (JSON.stringify({ ...known, gitDir: null }) !== JSON.stringify(wanted)) {
      throw ambiguous(`the worktree ${path} belongs to something else`);
    }
    // Complete. The engine compares its content with the source.
    if (known.gitDir !== null) return { path, branch };
    if (tip !== null && tip !== sourceCommit) {
      throw ambiguous(`the branch ${branch} has commits that ReviewLoop did not make`);
    }
    // We were interrupted while making it. Nobody has worked in it yet.
    if (findGitDir(commonDir, path) !== null) {
      // Twice, because Git locks a worktree while it creates it.
      await git.run(rootPath, ['worktree', 'remove', '--force', '--force', path]);
    }
    rmSync(path, { recursive: true, force: true });
    if (tip !== null) await git.run(rootPath, ['update-ref', '-d', ref, tip]);
  } else if (tip !== null || existsSync(path)) {
    throw ambiguous(
      `${tip === null ? path : `the branch ${branch}`} exists, but ReviewLoop did not make it`,
    );
  }

  saveRecord(path, wanted);
  await git.run(rootPath, [
    'worktree',
    'add',
    '--quiet',
    '--no-track',
    '-b',
    branch,
    path,
    sourceCommit,
  ]);
  const gitDir = findGitDir(commonDir, realpathSync.native(path));
  if (gitDir === null) throw new Error('Git does not know the worktree that it made');
  saveRecord(path, { ...wanted, gitDir });
  return { path, branch };
}

/** Removes a worktree of ReviewLoop, and its branch if that is still where it is expected. */
export async function removeWorktree(
  git: Git,
  path: string,
  branchAt: string | null,
): Promise<void> {
  const record = loadRecord(path);
  if (!record) return;
  const { rootPath, commonDir, branch } = record;
  if (findGitDir(commonDir, path) !== null) {
    await git.run(rootPath, ['worktree', 'remove', '--force', '--force', path]);
  }
  rmSync(path, { recursive: true, force: true });
  if (branchAt !== null)
    await git.run(rootPath, ['update-ref', '-d', `refs/heads/${branch}`, branchAt]);
  removeRecord(path);
}
