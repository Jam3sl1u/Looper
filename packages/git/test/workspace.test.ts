import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATTEMPT, BRANCH, JOB, makeWorld } from './world.js';

const ODD = ['with space', '-x', '*', 'a"b', 'line\nbreak', 'ünï/ç', "q'"];

describe('pinning', () => {
  it('gives commits, and notices when a branch moved or is gone', async () => {
    const { repo, source, workspace } = makeWorld({ a: '1' });
    repo.git('checkout', '--quiet', '-b', 'feature');
    const tip = repo.commit('two', { a: '2' });
    const refs = { rootPath: repo.path, sourceRef: 'feature', baseRef: 'main' };
    expect(await workspace.resolvePins(refs)).toEqual({
      sourceCommit: tip,
      baseCommit: source,
      mergeBase: source,
    });
    const next = repo.commit('three');
    expect(await workspace.currentRefs(refs)).toEqual({ source: next, base: source });
    repo.git('checkout', '--quiet', 'main');
    repo.git('branch', '--quiet', '-D', 'feature');
    expect(await workspace.currentRefs(refs)).toEqual({ source: null, base: source });
    await expect(workspace.resolvePins(refs)).rejects.toMatchObject({ code: 'INVALID_REF' });
  });
});

describe('a new worktree', () => {
  it('has the files of the source on its own branch', async () => {
    const { source, path, workspace, prepare, repo } = makeWorld({ a: '1', 'dir/b': '2' });
    expect(await prepare()).toEqual({ path, branch: BRANCH });
    expect(readFileSync(join(path, 'dir/b'), 'utf8')).toBe('2');
    const { head, headTree, tree, attemptId } = await workspace.snapshot(path);
    expect({ head, tree, attemptId }).toEqual({ head: source, tree: headTree, attemptId: null });
    expect(repo.git('rev-parse', BRANCH)).toBe(source);
    // Preparing again changes nothing.
    expect(await prepare()).toEqual({ path, branch: BRANCH });
  });

  it('has every file, although the checkout of the user has not', async () => {
    const { repo, path, prepare } = makeWorld({ 'a/x': '1', 'b/y': '2' });
    repo.git('sparse-checkout', 'set', 'a');
    expect(existsSync(join(repo.path, 'b'))).toBe(false);
    await prepare();
    expect(existsSync(join(path, 'b/y'))).toBe(true);
  });
});

describe('content', () => {
  it('counts new files, and leaves ignored ones out', async () => {
    const { path, workspace, prepare, source } = makeWorld({ '.gitignore': 'out/\n', a: '1' });
    await prepare();
    const before = await workspace.snapshot(path);
    mkdirSync(join(path, 'out'));
    writeFileSync(join(path, 'out/x'), '');
    expect(await workspace.snapshot(path)).toEqual(before);
    writeFileSync(join(path, 'new'), 'x\ny\n');
    const after = await workspace.snapshot(path);
    expect(after).toEqual({ ...before, tree: after.tree });
    expect(after.tree).not.toBe(before.tree);
    expect(await workspace.changes(path, source, null)).toEqual([
      { path: 'new', kind: 'added', lines: 2 },
    ]);
  });

  it('notices a change that keeps the size and the time of a file', async () => {
    const { path, workspace, prepare } = makeWorld({ a: 'one' });
    await prepare();
    utimesSync(join(path, 'a'), 1000, 1000);
    const before = await workspace.snapshot(path);
    writeFileSync(join(path, 'a'), 'two');
    utimesSync(join(path, 'a'), 1000, 1000);
    expect((await workspace.snapshot(path)).tree).not.toBe(before.tree);
  });

  it('lists changes of every kind, with odd names', async () => {
    const files = Object.fromEntries(ODD.map((name) => [name, 'old\n']));
    const { path, workspace, prepare, source } = makeWorld({ ...files, gone: '1\n2\n', run: '' });
    await prepare();
    for (const name of ODD) writeFileSync(join(path, name), 'new\n');
    rmSync(join(path, 'gone'));
    chmodSync(join(path, 'run'), 0o755);
    writeFileSync(join(path, 'bin'), Buffer.from([0, 1, 2]));
    symlinkSync('/etc/passwd', join(path, 'link'));
    const changes = await workspace.changes(path, source, null);
    const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
    expect([...changes].sort(byPath)).toEqual(
      [
        ...ODD.map((name) => ({ path: name, kind: 'modified', lines: 2 })),
        { path: 'gone', kind: 'deleted', lines: 2 },
        { path: 'run', kind: 'modified', lines: 0 },
        { path: 'bin', kind: 'added', lines: null },
        { path: 'link', kind: 'added', lines: 1 },
      ].sort(byPath),
    );
    const read = await workspace.readFiles(path, (await workspace.snapshot(path)).tree, [
      ...ODD,
      'bin',
      'link',
      'gone',
      '../a',
      '/etc/passwd',
      '',
    ]);
    expect(ODD.map((name) => read.get(name))).toEqual(ODD.map(() => 'new\n'));
    expect(['bin', 'link', 'gone', '../a', '/etc/passwd', ''].map((n) => read.get(n))).toEqual(
      Array(6).fill(null),
    );
  });

  it('shows a diff between versions, and one that can restore everything', async () => {
    const { path, workspace, prepare, source, repo } = makeWorld({ a: 'one\n', b: 'long\ntext\n' });
    await prepare();
    writeFileSync(join(path, 'a'), 'two\n');
    writeFileSync(join(path, 'bin'), Buffer.from([0, 1, 2]));
    const patch = await workspace.diff(path, source, null);
    expect(patch).toContain('GIT binary patch');
    const { commit } = await workspace.checkpoint(path, {
      jobId: JOB,
      attemptId: ATTEMPT,
      message: 'x',
    });
    const diff = await workspace.diff(path, source, commit);
    expect(diff).toContain('-one\n+two');
    expect(diff).toContain('Binary files');
    const file = join(repo.path, '..', `${JOB}.patch`);
    writeFileSync(file, `${patch}\n`);
    repo.git('apply', '--index', file);
    rmSync(file);
    expect(repo.git('write-tree')).toBe((await workspace.snapshot(path)).tree);
  });

  it('does not take a repository within the worktree for a file', async () => {
    const { path, workspace, prepare, repo } = makeWorld({ a: '1' });
    await prepare();
    const inner = join(path, 'inner');
    repo.git('init', '--quiet', inner);
    writeFileSync(join(inner, 'x'), '');
    const refused = () =>
      expect(workspace.snapshot(path)).rejects.toMatchObject({ code: 'AMBIGUOUS_STATE' });
    await refused();
    repo.git('-C', inner, 'add', 'x');
    repo.git('-C', inner, 'commit', '--quiet', '--message', 'inner');
    await refused();
  });
});

describe('a checkpoint', () => {
  it('is a commit of ReviewLoop on top, with its attempt', async () => {
    const { path, workspace, prepare, source, repo, checkpoint } = makeWorld({ a: '1' });
    await prepare();
    writeFileSync(join(path, 'a'), '2');
    const { commit, parent, tree } = await checkpoint('Iteration 1: address F1');
    expect(parent).toBe(source);
    expect(await workspace.snapshot(path)).toEqual({
      head: commit,
      headTree: tree,
      tree,
      parent: source,
      attemptId: ATTEMPT,
    });
    expect(repo.git('show', '--no-patch', '--format=%an <%ae>|%cn|%B', BRANCH)).toBe(
      `ReviewLoop <reviewloop@localhost>|ReviewLoop|Iteration 1: address F1\n\nReviewLoop-Job: ${JOB}\nReviewLoop-Attempt: ${ATTEMPT}`,
    );
    // An agent that runs `git status` or `git diff` sees nothing left over.
    expect(repo.git('-C', path, 'status', '--porcelain')).toBe('');
  });

  it('of someone else is not taken for ours', async () => {
    const { path, workspace, prepare, repo } = makeWorld({ a: '1' });
    await prepare();
    const message = `x\n\nReviewLoop-Attempt: ${ATTEMPT}`;
    repo.git('-C', path, 'commit', '--quiet', '--allow-empty', '--message', message);
    expect((await workspace.snapshot(path)).attemptId).toBeNull();
  });
});

describe('discarding changes', () => {
  it('restores the last checkpoint, and keeps ignored files', async () => {
    const files = { '.gitignore': 'out\n', a: '1', 'dir/b': '2' };
    const { path, workspace, prepare, checkpoint, repo } = makeWorld(files);
    await prepare();
    writeFileSync(join(path, 'a'), 'checkpoint');
    await checkpoint();
    const before = await workspace.snapshot(path);
    writeFileSync(join(path, 'a'), 'junk');
    rmSync(join(path, 'dir'), { recursive: true });
    writeFileSync(join(path, 'dir'), 'a file now');
    writeFileSync(join(path, 'out'), 'installed');
    writeFileSync(join(path, 'staged'), '');
    await workspace.snapshot(path);
    writeFileSync(join(path, 'untracked'), '');
    repo.git('init', '--quiet', join(path, 'inner'));
    await workspace.discardChanges(path);
    expect(await workspace.snapshot(path)).toEqual(before);
    expect(readFileSync(join(path, 'a'), 'utf8')).toBe('checkpoint');
    expect(['out', 'staged', 'untracked', 'inner'].map((n) => existsSync(join(path, n)))).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });
});

it('calls at the same time do not disturb each other', async () => {
  const { path, workspace, prepare, source } = makeWorld({ a: '1' });
  await prepare();
  writeFileSync(join(path, 'b'), '');
  const results = await Promise.all(
    Array.from({ length: 5 }, async () => [
      (await workspace.snapshot(path)).tree,
      (await workspace.changes(path, source, null)).length,
    ]),
  );
  expect(new Set(results.map(String)).size).toBe(1);
});
