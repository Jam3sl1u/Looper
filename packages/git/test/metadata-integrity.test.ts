import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { photograph } from '../../../tests/support/photograph.js';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { createGitWorkspace } from '../src/index.js';
import { trap } from './trap.js';
import { BRANCH, JOB, makeWorld } from './world.js';

// S5 of the threat model.
describe('the data of the user', () => {
  it('stays byte-identical, except for a new branch, objects and the worktree entry', async () => {
    const { repo, source, path, workspace, prepare, checkpoint } = makeWorld({ a: '1', b: '1' });
    repo.write({ a: 'stashed' });
    repo.git('stash', 'push', '--quiet');
    repo.write({ a: 'staged' });
    repo.git('add', 'a');
    repo.write({ a: 'changed again', b: 'changed', untracked: '' });
    const before = photograph(repo.path);

    await prepare();
    writeFileSync(join(path, 'a'), 'fixed');
    writeFileSync(join(path, 'c'), 'new');
    await workspace.diff(path, source, null);
    await checkpoint();
    writeFileSync(join(path, 'a'), 'junk');
    await workspace.discardChanges(path);
    await workspace.currentRefs({ rootPath: repo.path, sourceRef: 'main', baseRef: 'main' });

    const after = photograph(repo.path);
    const isOurs = (name: string): boolean =>
      /^\.git\/(objects|worktrees\/job_\w+)\//.test(name) ||
      [`.git/refs/heads/${BRANCH}`, `.git/logs/refs/heads/${BRANCH}`].includes(name);
    // Nothing that was there is different or gone, and everything new is ours.
    expect(after).toMatchObject(before);
    expect(Object.keys(after).filter((name) => !(name in before) && !isOurs(name))).toEqual([]);
  });
});

describe('programs in configuration and repository', () => {
  it('never run', async () => {
    const { command, sprung } = trap();
    const attributes = '* filter=evil diff=evil\n';
    const { repo, source, path, workspace, prepare, checkpoint } = makeWorld({
      a: '1\n',
      '.gitattributes': attributes,
    });
    const hooks = makeTmpDir();
    for (const name of [
      ...['post-checkout', 'pre-commit', 'commit-msg', 'post-commit', 'prepare-commit-msg'],
      ...['reference-transaction', 'post-index-change', 'fsmonitor-watchman'],
    ]) {
      writeFileSync(join(hooks, name), `#!/bin/sh\nexec '${command}' </dev/null\n`);
      chmodSync(join(hooks, name), 0o755);
    }
    for (const [key, value] of Object.entries({
      'core.hooksPath': hooks,
      'core.fsmonitor': command,
      'filter.evil.clean': command,
      'filter.evil.smudge': command,
      'filter.evil.process': command,
      'diff.evil.command': command,
      'diff.evil.textconv': command,
      'diff.external': command,
      'commit.gpgsign': 'true',
      'gpg.program': command,
      'core.editor': command,
      'core.pager': command,
    })) {
      repo.git('config', key, value);
    }
    await prepare();
    writeFileSync(join(path, 'a'), '2\n');
    const { commit } = await checkpoint();
    expect(await workspace.diff(path, source, commit)).toContain('-1\n+2');
    expect(await workspace.changes(path, source, commit)).toHaveLength(1);
    (await workspace.locationMap(path, source, commit))({ file: 'a', startLine: 1, endLine: 1 });
    writeFileSync(join(path, 'a'), '3\n');
    await workspace.discardChanges(path);
    expect(sprung()).toBe(false);
  });
});

describe('a worktree that is not as ReviewLoop left it', () => {
  const AMBIGUOUS = { code: 'AMBIGUOUS_STATE' };

  it('is refused when its .git file changed, and what that names is not used', async () => {
    const { repo, path, workspace, prepare } = makeWorld({ a: '1' });
    await prepare();
    const { command, sprung } = trap();
    const evil = join(path, 'evil');
    repo.git('init', '--quiet', evil);
    repo.git('-C', evil, 'config', 'core.fsmonitor', command);
    writeFileSync(join(path, '.git'), `gitdir: ${join(evil, '.git')}\n`);
    await expect(workspace.snapshot(path)).rejects.toMatchObject(AMBIGUOUS);
    await expect(workspace.discardChanges(path)).rejects.toMatchObject(AMBIGUOUS);
    rmSync(join(path, '.git'));
    mkdirSync(join(path, '.git'));
    await expect(workspace.snapshot(path)).rejects.toMatchObject(AMBIGUOUS);
    expect(sprung()).toBe(false);
  });

  it('is refused on another branch', async () => {
    const { repo, path, workspace, prepare } = makeWorld({ a: '1' });
    await prepare();
    repo.git('-C', path, 'checkout', '--quiet', '-b', 'other');
    await expect(workspace.snapshot(path)).rejects.toMatchObject(AMBIGUOUS);
  });

  it('is refused when ReviewLoop did not make it, and stays', async () => {
    const { path, workspace, prepare, repo, source } = makeWorld({ a: '1' });
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'precious'), '');
    await expect(prepare()).rejects.toMatchObject(AMBIGUOUS);
    await expect(workspace.snapshot(path)).rejects.toMatchObject(AMBIGUOUS);
    expect(existsSync(join(path, 'precious'))).toBe(true);
    rmSync(path, { recursive: true });
    repo.git('branch', BRANCH, source);
    await expect(prepare()).rejects.toMatchObject(AMBIGUOUS);
    expect(repo.git('rev-parse', BRANCH)).toBe(source);
  });

  it('is refused for another source or repository', async () => {
    const { workspace, prepare, repo, source } = makeWorld({ a: '1' });
    await prepare();
    const sourceCommit = repo.commit('two');
    const again = { jobId: JOB, rootPath: repo.path };
    await expect(workspace.prepare({ ...again, sourceCommit })).rejects.toMatchObject(AMBIGUOUS);
    await workspace.prepare({ ...again, sourceCommit: source });
  });
});

// What was checked can change before it is used. A `git` in front of the real one does it then.
describe('between the check and the use', () => {
  /** A workspace that runs a shell script just before one kind of Git command. */
  function interfere(worktreesDir: string, subcommand: string, script: string) {
    const bin = makeTmpDir();
    const PATH = process.env['PATH'] ?? '';
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
PATH='${PATH}'
case " $* " in *" ${subcommand} "*) ${script} ;; esac
exec git "$@"
`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const env = { ...process.env, PATH: `${bin}:${PATH}` };
    return createGitWorkspace({ env, worktreesDir });
  }

  it('a branch that moves is not overwritten', async () => {
    const { repo, path, worktreesDir, prepare } = makeWorld({ a: '1' });
    await prepare();
    writeFileSync(join(path, 'a'), '2');
    const theirs = repo.git('commit-tree', '-m', 'theirs', '-p', 'main', 'main^{tree}');
    const move = `git -C '${repo.path}' update-ref 'refs/heads/${BRANCH}' ${theirs}`;
    const workspace = interfere(worktreesDir, 'update-ref', move);
    const checkpoint = workspace.checkpoint(path, { jobId: JOB, attemptId: 'att_1', message: 'x' });
    await expect(checkpoint).rejects.toThrow();
    expect(repo.git('rev-parse', BRANCH)).toBe(theirs);
  });

  it('a .git file that is replaced leads nowhere', async () => {
    const { repo, path, worktreesDir, prepare } = makeWorld({ a: '1' });
    await prepare();
    writeFileSync(join(path, 'a'), '2');
    const evil = makeTmpDir();
    repo.git('init', '--quiet', evil);
    const replace = `echo 'gitdir: ${evil}/.git' > '${path}/.git'`;
    const workspace = interfere(worktreesDir, 'commit-tree', replace);
    const { commit } = await workspace.checkpoint(path, {
      jobId: JOB,
      attemptId: 'att_1',
      message: 'x',
    });
    expect(repo.git('rev-parse', BRANCH)).toBe(commit);
    expect(repo.git('show', `${BRANCH}:a`)).toBe('2');
  });
});

describe('after a crash', () => {
  /** As if the process had ended before the worktree was recorded as complete. */
  function forget(path: string): void {
    const file = `${path}.json`;
    const record = JSON.parse(readFileSync(file, 'utf8')) as object;
    writeFileSync(file, JSON.stringify({ ...record, gitDir: null }));
  }

  it.each<[string, (world: ReturnType<typeof makeWorld>) => void]>([
    [
      'before Git started',
      ({ repo, path }) => {
        repo.git('worktree', 'remove', '--force', path);
        repo.git('branch', '--quiet', '-D', BRANCH);
      },
    ],
    [
      'with only the branch made',
      ({ repo, path }) => {
        repo.git('worktree', 'remove', '--force', path);
      },
    ],
    [
      'with files missing',
      ({ path }) => {
        rmSync(join(path, 'a'));
      },
    ],
    [
      'while Git held its lock',
      ({ repo, path }) => {
        repo.git('worktree', 'lock', path);
      },
    ],
    [
      'with the directory gone',
      ({ path }) => {
        rmSync(path, { recursive: true });
      },
    ],
    ['with everything done', () => undefined],
  ])('%s, the worktree is made again', async (_, damage) => {
    const world = makeWorld({ a: '1' });
    await world.prepare();
    forget(world.path);
    damage(world);
    expect(await world.prepare()).toEqual({ path: world.path, branch: BRANCH });
    const { head, headTree, tree } = await world.workspace.snapshot(world.path);
    expect([head, tree]).toEqual([world.source, headTree]);
    expect(readFileSync(join(world.path, 'a'), 'utf8')).toBe('1');
  });

  it('a branch with commits is not removed', async () => {
    const world = makeWorld({ a: '1' });
    await world.prepare();
    forget(world.path);
    world.repo.git('-C', world.path, 'commit', '--quiet', '--allow-empty', '--message', 'work');
    await expect(world.prepare()).rejects.toMatchObject({ code: 'AMBIGUOUS_STATE' });
    expect(existsSync(world.path)).toBe(true);
  });

  it('another engine finds the worktree and its checkpoints', async () => {
    const { path, prepare, checkpoint, worktreesDir } = makeWorld({ a: '1' });
    await prepare();
    writeFileSync(join(path, 'a'), '2');
    const { commit } = await checkpoint();
    const next = createGitWorkspace({ env: process.env, worktreesDir });
    expect(await next.snapshot(path)).toMatchObject({ head: commit });
  });

  it('a lock that a killed Git left is removed, but not a new one', async () => {
    const { repo, path, workspace, prepare } = makeWorld({ a: '1' });
    await prepare();
    const lock = join(repo.path, '.git/worktrees', JOB, 'index.lock');
    writeFileSync(lock, '');
    utimesSync(lock, 1000, 1000);
    await workspace.snapshot(path);
    expect(existsSync(lock)).toBe(false);
    writeFileSync(lock, '');
    const waiting = workspace.snapshot(path);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(lock)).toBe(true);
    rmSync(lock);
    await waiting;
  });

  it('a commit of someone else is kept below a checkpoint, and visible as its parent', async () => {
    const { repo, path, prepare, checkpoint } = makeWorld({ a: '1' });
    await prepare();
    writeFileSync(join(path, 'a'), '2');
    await checkpoint();
    repo.git('-C', path, 'commit', '--quiet', '--allow-empty', '--message', 'theirs');
    const theirs = repo.git('rev-parse', BRANCH);
    writeFileSync(join(path, 'a'), '3');
    expect((await checkpoint()).parent).toBe(theirs);
  });
});
