import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeTmpDir } from './tmp-dir.js';

export interface TmpRepo {
  readonly path: string;
  /** Runs Git in the repository and returns its trimmed output. */
  git(...args: string[]): string;
  /** Writes files without staging them. */
  write(files: Record<string, string>): void;
  /** Writes files, commits everything and returns the commit hash. */
  commit(message: string, files?: Record<string, string>): string;
}

/**
 * A real Git repository on branch `main`, with no commits. It ignores the machine's Git
 * configuration and fixes identity and dates, so equal steps give equal hashes everywhere.
 */
export function makeTmpRepo(): TmpRepo {
  const path = makeTmpDir();
  let commits = 0;

  const git = (...args: string[]): string => {
    const date = `${1_700_000_000 + commits} +0000`;
    return execFileSync('git', args, {
      cwd: path,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // Replaces the environment, so variables such as GIT_DIR cannot leak in.
      env: {
        PATH: process.env['PATH'],
        HOME: path,
        LC_ALL: 'C',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
        GIT_COMMITTER_DATE: date,
      },
    }).trim();
  };

  const write = (files: Record<string, string>): void => {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(path, name)), { recursive: true });
      writeFileSync(join(path, name), content);
    }
  };

  git('init', '--quiet', '--initial-branch=main', '--template=');
  git('config', 'core.autocrlf', 'false');

  return {
    path,
    git,
    write,
    commit(message, files = {}) {
      write(files);
      commits += 1;
      git('add', '--all');
      git('commit', '--quiet', '--allow-empty', '--message', message);
      return git('rev-parse', 'HEAD');
    },
  };
}
