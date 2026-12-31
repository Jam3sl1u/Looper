import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTmpRepo } from '../../../tests/support/tmp-repo.js';
import { createGit, GitError, splitZ } from '../src/index.js';
import { trap } from './trap.js';

describe('running Git', () => {
  it('ignores variables that point Git elsewhere', async () => {
    const [repo, other] = [makeTmpRepo(), makeTmpRepo()];
    const head = repo.commit('one', { a: '1' });
    other.commit('two', { b: '2' });
    const git = createGit({
      ...process.env,
      GIT_DIR: join(other.path, '.git'),
      GIT_WORK_TREE: other.path,
    });
    expect(await git.text(repo.path, ['rev-parse', 'HEAD'])).toBe(head);
  });

  it.each(['evil', 'a=b', 'with.dot'])('starts no filter program: %s', async (name) => {
    const repo = makeTmpRepo();
    const { command, sprung } = trap();
    for (const kind of ['clean', 'smudge', 'process']) {
      repo.git('config', `filter.${name}.${kind}`, command);
    }
    repo.git('config', `filter.${name}.required`, 'true');
    repo.write({ '.gitattributes': `* filter=${name}\n`, a: 'text' });
    const git = createGit(process.env);
    await git.run(repo.path, ['add', '--all']);
    expect(sprung()).toBe(false);
    expect(await git.text(repo.path, ['cat-file', '-p', ':a'])).toBe('text');
  });

  it('shows what a commit really holds, not what replaces it', async () => {
    const repo = makeTmpRepo();
    const real = repo.commit('one', { a: 'real' });
    const fake = repo.commit('two', { a: 'fake' });
    repo.git('replace', real, fake);
    expect(await createGit(process.env).text(repo.path, ['show', `${real}:a`])).toBe('real');
  });

  it('says what went wrong, and lets a caller expect an exit code', async () => {
    const repo = makeTmpRepo();
    const git = createGit(process.env);
    const args = ['rev-parse', '--verify', 'HEAD'];
    await expect(git.run(repo.path, args)).rejects.toThrow(GitError);
    expect(await git.run(repo.path, args, { allow: [128] })).toMatchObject({ code: 128 });
  });

  it('refuses names that are not UTF-8', () => {
    expect(splitZ(Buffer.from('a\0b\0'))).toEqual(['a', 'b']);
    expect(() => splitZ(Buffer.from([0xff, 0]))).toThrow('not valid UTF-8');
  });
});
