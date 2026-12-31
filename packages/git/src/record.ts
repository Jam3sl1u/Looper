import { WorkspaceError } from '@reviewloop/core/ports';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GitPlace } from './exec.js';

/**
 * What ReviewLoop knows about a worktree it made. It lies next to the worktree and not in it, so
 * nothing that runs in the worktree can change it.
 */
export interface WorktreeRecord {
  readonly version: 1;
  readonly rootPath: string;
  readonly commonDir: string;
  readonly branch: string;
  readonly sourceCommit: string;
  /** Git's data of the worktree. Null until the worktree is complete. */
  readonly gitDir: string | null;
}

const recordPath = (path: string): string => `${path}.json`;
const ambiguous = (message: string): WorkspaceError =>
  new WorkspaceError('AMBIGUOUS_STATE', message);

export function saveRecord(path: string, record: WorktreeRecord): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${recordPath(path)}.new`;
  writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
  renameSync(temporary, recordPath(path));
}

export const removeRecord = (path: string): void => {
  rmSync(recordPath(path), { force: true });
};

export function loadRecord(path: string): WorktreeRecord | null {
  let text: string;
  try {
    text = readFileSync(recordPath(path), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const record = JSON.parse(text) as WorktreeRecord;
    if ((record.version as number) === 1) return record;
  } catch {
    // Handled below.
  }
  throw ambiguous(`the record of the worktree ${path} is damaged`);
}

export interface OwnWorktree {
  readonly record: WorktreeRecord;
  readonly place: Exclude<GitPlace, string>;
}

/** Opens a worktree that ReviewLoop made, if its link to the repository is still the original. */
export function openWorktree(path: string): OwnWorktree {
  const record = loadRecord(path);
  if (record?.gitDir == null) throw ambiguous(`${path} is no worktree of ReviewLoop`);
  const { gitDir } = record;
  const link = join(path, '.git');
  let isIntact = false;
  try {
    isIntact = lstatSync(link).isFile() && readFileSync(link, 'utf8') === `gitdir: ${gitDir}\n`;
  } catch {
    // Missing.
  }
  if (!isIntact) throw ambiguous(`the .git file of ${path} was changed or removed`);
  return { record, place: { cwd: path, gitDir, workTree: path } };
}
