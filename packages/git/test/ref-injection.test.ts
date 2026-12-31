import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { makeTmpRepo } from '../../../tests/support/tmp-repo.js';
import { createGit, findCommit, inspectRepository } from '../src/index.js';

const git = createGit(process.env);

// S10 of the threat model.
describe('a ref is never an option or an expression with side effects', () => {
  it.each([
    '--all',
    '--output=stolen',
    '-x',
    '',
    'main..feature',
    'main feature',
    '^main',
    'a\0b',
    '$(touch stolen)',
    ':/two',
    '--end-of-options',
    'main\nfeature',
  ])('%j', async (ref) => {
    const repo = makeTmpRepo();
    repo.commit('one', { a: '1' });
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('two', { a: '2' });
    const before = repo.git('status', '--porcelain');
    expect(await findCommit(git, repo.path, ref)).toBeNull();
    expect(repo.git('status', '--porcelain')).toBe(before);
  });

  it('a branch whose name looks like an option can be reviewed by its full name', async () => {
    const repo = makeTmpRepo();
    repo.commit('one', { a: '1' });
    const commit = repo.git('commit-tree', '-p', 'HEAD', '-m', 'x', 'HEAD^{tree}');
    repo.git('update-ref', 'refs/heads/--upload-pack=x', commit);
    const { source } = await inspectRepository(git, {
      path: repo.path,
      source: 'refs/heads/--upload-pack=x',
    });
    expect(source).toEqual({ ref: 'refs/heads/--upload-pack=x', commit });
  });

  it('nor is a path to a repository', async () => {
    const path = join(makeTmpDir(), '--bare');
    await expect(inspectRepository(git, { path })).rejects.toThrow();
  });
});
