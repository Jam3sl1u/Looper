import { WorkspaceError, type WorkspaceErrorCode } from '@reviewloop/core/ports';
import { existsSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { type Git, GitError, splitZ } from './exec.js';
import { listFiles, readTexts, SUBMODULE, type TreeEntry } from './objects.js';
import {
  findCommit,
  findDefaultBase,
  findMergeBase,
  type NamedCommit,
  nameCommit,
} from './refs.js';

export type PreflightProblem =
  | 'NOT_A_REPOSITORY'
  | 'BARE'
  | 'NO_COMMITS'
  | 'OPERATION_IN_PROGRESS'
  | 'PARTIAL_CLONE'
  | 'REF_NOT_FOUND'
  | 'NO_DEFAULT_BASE'
  | 'SHALLOW'
  | 'UNRELATED'
  | 'SAME_COMMIT'
  | 'SUBMODULES'
  | 'FILTERS';

/** ReviewLoop cannot work on this repository, or on these refs. */
export class PreflightError extends WorkspaceError {
  constructor(
    readonly problem: PreflightProblem,
    message: string,
    code: WorkspaceErrorCode = 'INVALID_REPOSITORY',
  ) {
    super(code, message);
  }
}

export interface RepositoryPlace {
  /** Canonical path of the checkout. */
  readonly rootPath: string;
  /** Data of this checkout. The same as `commonDir`, except in a linked worktree. */
  readonly gitDir: string;
  /** What all worktrees of the repository share. */
  readonly commonDir: string;
  readonly isShallow: boolean;
}

export interface RepositoryInspection {
  readonly repository: RepositoryPlace;
  readonly source: NamedCommit;
  readonly base: NamedCommit;
  readonly mergeBase: string;
  /** Changed or new files in the checkout. They are not part of the review. */
  readonly uncommittedFiles: number;
  /** Tracked files that, by their name, may hold secrets. */
  readonly secretFiles: readonly string[];
}

export async function locateRepository(git: Git, path: string): Promise<RepositoryPlace> {
  const start = resolve(path);
  let answer: string;
  try {
    answer = await git.text(start, [
      'rev-parse',
      '--is-bare-repository',
      '--is-shallow-repository',
      '--absolute-git-dir',
      '--git-common-dir',
    ]);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    // Git's own words name the remedy, for example for a repository of another user.
    const detail = error.stderr.trim().split('\n')[0] ?? '';
    throw new PreflightError('NOT_A_REPOSITORY', `${start} is no Git repository: ${detail}`);
  }
  const [isBare, isShallow, gitDir = '', commonDir = ''] = answer.split('\n');
  if (isBare === 'true') {
    throw new PreflightError('BARE', `${start} is a bare repository. Use a checkout of it`);
  }
  let root: string;
  try {
    root = await git.text(start, ['rev-parse', '--show-toplevel']);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    throw new PreflightError('NOT_A_REPOSITORY', `${start} is inside the data of Git`);
  }
  return {
    rootPath: realpathSync.native(root),
    gitDir: realpathSync.native(gitDir),
    commonDir: realpathSync.native(resolve(start, commonDir)),
    isShallow: isShallow === 'true',
  };
}

const OPERATIONS = {
  MERGE_HEAD: 'a merge',
  CHERRY_PICK_HEAD: 'a cherry-pick',
  REVERT_HEAD: 'a revert',
  'rebase-merge': 'a rebase',
  'rebase-apply': 'a rebase',
  BISECT_LOG: 'a bisect',
} as const;

function requireNoOperation({ gitDir }: RepositoryPlace): void {
  for (const [file, name] of Object.entries(OPERATIONS)) {
    if (existsSync(join(gitDir, file))) {
      throw new PreflightError('OPERATION_IN_PROGRESS', `finish or abort ${name} first`);
    }
  }
}

/** The merge base, or an error that says why there is none. */
export async function requireMergeBase(
  git: Git,
  { rootPath, isShallow }: RepositoryPlace,
  source: string,
  base: string,
): Promise<string> {
  const mergeBase = await findMergeBase(git, rootPath, source, base);
  if (mergeBase !== null) return mergeBase;
  throw isShallow
    ? new PreflightError(
        'SHALLOW',
        'this shallow clone does not reach back to where the branches parted. Run: git fetch --unshallow',
      )
    : new PreflightError('UNRELATED', 'source and base have no common history');
}

/** Content that only exists after a program ran on it cannot be reviewed as it is stored. */
async function requirePlainFiles(
  git: Git,
  { rootPath }: RepositoryPlace,
  files: readonly TreeEntry[],
): Promise<void> {
  const submodule = files.find((f) => f.mode === SUBMODULE);
  if (submodule) {
    throw new PreflightError('SUBMODULES', `submodules are not supported: ${submodule.path}`);
  }
  const { stdout } = await git.run(
    rootPath,
    ['config', '-z', '--type=bool', '--get-regexp', '^filter\\..*\\.required$'],
    { allow: [1] },
  );
  const required = splitZ(stdout).flatMap((entry) => {
    const [key = '', value] = entry.split('\n');
    return value === 'true' ? [key.slice('filter.'.length, -'.required'.length)] : [];
  });
  const attributes = await readTexts(
    git,
    rootPath,
    files.filter((f) => basename(f.path) === '.gitattributes'),
  );
  for (const [path, text] of attributes) {
    for (const [, name = ''] of text.matchAll(/^\s*[^#\s].*?\sfilter=(\S+)/gm)) {
      if (name === 'lfs' || required.includes(name)) {
        throw new PreflightError(
          'FILTERS',
          `${path} uses the filter "${name}". ${name === 'lfs' ? 'Git LFS is' : 'Required filters are'} not supported`,
        );
      }
    }
  }
}

const SECRET_NAMES = [
  /^\.env(\.(?!example$|sample$|template$|dist$).+)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i,
  /^\.(npmrc|pypirc|netrc|pgpass|git-credentials|htpasswd)$/i,
  /^(credentials|secrets?)(\.(json|ya?ml|toml|ini|env|txt))?$/i,
  /^service[-_]account.*\.json$/i,
  /\.tfstate(\.backup)?$/i,
];
export const looksLikeSecret = (path: string): boolean =>
  SECRET_NAMES.some((pattern) => pattern.test(basename(path)));

/** Finds out what is to be reviewed, and refuses what ReviewLoop cannot handle. Changes nothing. */
export async function inspectRepository(
  git: Git,
  request: { readonly path: string; readonly source?: string; readonly base?: string },
): Promise<RepositoryInspection> {
  const repository = await locateRepository(git, request.path);
  const { rootPath } = repository;
  if ((await findCommit(git, rootPath, 'HEAD')) === null) {
    throw new PreflightError('NO_COMMITS', 'there is no commit yet');
  }
  requireNoOperation(repository);
  const partial = await git.run(
    rootPath,
    ['config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$'],
    { allow: [1] },
  );
  if (partial.code === 0) {
    throw new PreflightError(
      'PARTIAL_CLONE',
      'a partial clone may need its server to read a file. Use a full clone',
    );
  }

  const find = async (ref: string): Promise<NamedCommit> => {
    const found = await nameCommit(git, rootPath, ref);
    if (found) return found;
    throw new PreflightError('REF_NOT_FOUND', `there is no commit "${ref}"`, 'INVALID_REF');
  };
  const source = await find(request.source ?? 'HEAD');
  const base =
    request.base === undefined ? await findDefaultBase(git, rootPath) : await find(request.base);
  if (!base) {
    throw new PreflightError(
      'NO_DEFAULT_BASE',
      'there is no origin/HEAD, main or master. Name the base branch',
      'INVALID_REF',
    );
  }
  const mergeBase = await requireMergeBase(git, repository, source.commit, base.commit);
  if (mergeBase === source.commit) {
    throw new PreflightError(
      'SAME_COMMIT',
      `${source.ref} has nothing that ${base.ref} does not have`,
      'INVALID_REF',
    );
  }
  const files = await listFiles(git, rootPath, source.commit);
  await requirePlainFiles(git, repository, files);
  const status = await git.run(rootPath, [
    'status',
    '-z',
    '--porcelain',
    '--no-renames',
    '--untracked-files=normal',
  ]);
  return {
    repository,
    source,
    base,
    mergeBase,
    uncommittedFiles: status.stdout.toString('latin1').split('\0').length - 1,
    secretFiles: files.map((f) => f.path).filter(looksLikeSecret),
  };
}

/** Text of one file of a commit, or null. */
export async function readFileAt(
  git: Git,
  rootPath: string,
  commit: string,
  path: string,
): Promise<string | null> {
  const texts = await readTexts(git, rootPath, await listFiles(git, rootPath, commit, [path]));
  return texts.get(path) ?? null;
}
