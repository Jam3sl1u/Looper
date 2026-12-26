import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { makeTmpRepo, type TmpRepo } from '../../../tests/support/tmp-repo.js';
import {
  createGit,
  inspectRepository,
  looksLikeSecret,
  type PreflightProblem,
  readFileAt,
} from '../src/index.js';

const git = createGit(process.env);
const inspect = (path: string, refs: { source?: string; base?: string } = {}) =>
  inspectRepository(git, { path, ...refs });

/** `main` with one commit, and `feature` with one more, checked out. */
function makeBranch(files: Record<string, string> = { b: '2' }): TmpRepo & { base: string } {
  const repo = makeTmpRepo();
  const base = repo.commit('one', { a: '1' });
  repo.git('checkout', '--quiet', '-b', 'feature');
  repo.commit('two', files);
  return { ...repo, base };
}

describe('what is reviewed', () => {
  it('is the current branch against the default base', async () => {
    const repo = makeBranch();
    expect(await inspect(join(repo.path))).toEqual({
      repository: {
        rootPath: repo.path,
        gitDir: join(repo.path, '.git'),
        commonDir: join(repo.path, '.git'),
        isShallow: false,
      },
      source: { ref: 'refs/heads/feature', commit: repo.git('rev-parse', 'feature') },
      base: { ref: 'refs/heads/main', commit: repo.base },
      mergeBase: repo.base,
      uncommittedFiles: 0,
      secretFiles: [],
    });
  });

  it('starts from a directory below the root, and in a linked worktree', async () => {
    const repo = makeBranch({ 'dir/b': '2' });
    expect((await inspect(join(repo.path, 'dir'))).repository.rootPath).toBe(repo.path);
    const linked = join(makeTmpDir(), 'linked');
    repo.git('worktree', 'add', '--quiet', '-b', 'other', linked);
    const { repository, source } = await inspect(linked);
    expect(source.ref).toBe('refs/heads/other');
    expect(repository).toMatchObject({ rootPath: linked, commonDir: join(repo.path, '.git') });
    expect(repository.gitDir).not.toBe(repository.commonDir);
  });

  it('prefers the default branch of origin', async () => {
    const repo = makeBranch();
    repo.git('update-ref', 'refs/remotes/origin/trunk', repo.base);
    repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    expect((await inspect(repo.path)).base.ref).toBe('refs/remotes/origin/trunk');
  });

  it('can be a detached HEAD, which is named by its commit', async () => {
    const repo = makeBranch();
    repo.git('checkout', '--quiet', '--detach');
    const { source } = await inspect(repo.path);
    expect(source.ref).toBe(source.commit);
    expect((await inspect(repo.path, { source: 'feature' })).source.ref).toBe('refs/heads/feature');
  });

  it('leaves uncommitted files out, and counts them', async () => {
    const repo = makeBranch();
    repo.write({ a: 'changed', 'new file': '', '-x': '' });
    expect((await inspect(repo.path)).uncommittedFiles).toBe(3);
  });

  it('names files that may hold secrets', async () => {
    const repo = makeBranch({ '.env': '', 'x/.env.example': '', 'x/server.key': '', 'k.ts': '' });
    expect((await inspect(repo.path)).secretFiles).toEqual(['.env', 'x/server.key']);
    expect(['.env.local', 'id_rsa', 'secrets.yaml', '.npmrc'].every(looksLikeSecret)).toBe(true);
    expect(['env.ts', 'keyboard.ts', 'secretary.md'].some(looksLikeSecret)).toBe(false);
  });
});

describe('what is refused', () => {
  const refused = (path: string, problem: PreflightProblem, refs = {}) =>
    expect(inspect(path, refs)).rejects.toMatchObject({ name: 'WorkspaceError', problem });

  it('no repository, a bare one, and the inside of .git', async () => {
    await refused(makeTmpDir(), 'NOT_A_REPOSITORY');
    const bare = makeTmpDir();
    execFileSync('git', ['init', '--quiet', '--bare', bare]);
    await refused(bare, 'BARE');
    await refused(join(makeBranch().path, '.git'), 'NOT_A_REPOSITORY');
  });

  it('no commit yet', () => refused(makeTmpRepo().path, 'NO_COMMITS'));

  it('a merge in progress', async () => {
    const repo = makeBranch({ a: 'theirs' });
    repo.git('checkout', '--quiet', 'main');
    repo.commit('three', { a: 'ours' });
    expect(() => repo.git('merge', 'feature')).toThrow();
    await refused(repo.path, 'OPERATION_IN_PROGRESS', { source: 'feature' });
  });

  it('refs that do not exist, and a missing default base', async () => {
    const repo = makeBranch();
    await refused(repo.path, 'REF_NOT_FOUND', { source: 'nope' });
    await refused(repo.path, 'REF_NOT_FOUND', { base: 'nope' });
    repo.git('branch', '--quiet', '-m', 'main', 'trunk');
    await refused(repo.path, 'NO_DEFAULT_BASE');
  });

  it('a branch with nothing new', async () => {
    await refused(makeBranch().path, 'SAME_COMMIT', { source: 'main', base: 'feature' });
  });

  it('histories without a common commit', async () => {
    const repo = makeBranch();
    repo.git('checkout', '--quiet', '--orphan', 'alone');
    repo.commit('alone');
    await refused(repo.path, 'UNRELATED');
  });

  it('a clone that is too shallow, but not one that is deep enough', async () => {
    const repo = makeBranch();
    repo.git('checkout', '--quiet', 'main');
    repo.commit('three', { c: '3' });
    const clone = (depth: number): string => {
      const path = join(makeTmpDir(), 'clone');
      const url = pathToFileURL(repo.path).href;
      repo.git('clone', '--quiet', `--depth=${depth}`, '--no-single-branch', url, path);
      return path;
    };
    await refused(clone(1), 'SHALLOW', { source: 'origin/feature' });
    const { repository } = await inspect(clone(2), { source: 'origin/feature' });
    expect(repository.isShallow).toBe(true);
  });

  it('a partial clone', async () => {
    const repo = makeBranch();
    repo.git('config', 'remote.origin.promisor', 'true');
    await refused(repo.path, 'PARTIAL_CLONE');
  });

  it('submodules', async () => {
    const repo = makeBranch();
    repo.git('update-index', '--add', '--cacheinfo', `160000,${repo.base},vendor/lib`);
    repo.git('commit', '--quiet', '--message', 'link');
    await refused(repo.path, 'SUBMODULES');
  });

  it('Git LFS and required filters, but not other ones', async () => {
    await refused(
      makeBranch({ 'x/.gitattributes': '# c\n*.bin filter=lfs diff=lfs\n' }).path,
      'FILTERS',
    );
    const repo = makeBranch({ '.gitattributes': '*.nb -text filter=strip\n' });
    repo.git('config', 'filter.strip.clean', 'cat');
    await inspect(repo.path);
    repo.git('config', 'filter.strip.required', 'yes');
    await refused(repo.path, 'FILTERS');
  });
});

it('reads one file as it was at a commit', async () => {
  const repo = makeBranch({ '.reviewloop.yaml': 'version: 1\n', bin: 'a\0b' });
  const read = (ref: string, path: string) => readFileAt(git, repo.path, ref, path);
  expect(await read('feature', '.reviewloop.yaml')).toBe('version: 1\n');
  expect(await read('main', '.reviewloop.yaml')).toBeNull();
  expect(await read('feature', 'bin')).toBeNull();
});
