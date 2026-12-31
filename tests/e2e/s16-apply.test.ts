import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canRunChecks, makeSlice } from '../support/slice.js';

type Slice = ReturnType<typeof makeSlice>;
const files = { 'src/app.ts': 'BUG leak\n' };

async function ready(options: Parameters<typeof makeSlice>[0] = { files }) {
  const slice = makeSlice(options);
  const { job } = await slice.start();
  expect(job.state).toBe('READY_TO_MERGE');
  return { slice, id: job.id, result: job.resultCommit ?? '' };
}
const apply = (slice: Slice, id: string, ...args: string[]) =>
  slice.run(['jobs', 'apply', id, '--yes', ...args]);
const stateOf = async (slice: Slice, id: string) => (await slice.client.get(id)).state;

describe.skipIf(!canRunChecks)('S16: applying a result', () => {
  it('moves the branch and the files of the user to exactly what was reviewed', async () => {
    const { slice, id, result } = await ready();
    const { repo } = slice;
    // A person has to say yes.
    expect(await slice.run(['jobs', 'apply', id])).toMatchObject({ code: 4 });
    const no = { ask: () => Promise.resolve('no') };
    expect(await slice.run(['jobs', 'apply', id], no)).toMatchObject({ code: 4 });
    expect(repo.git('rev-parse', 'feature')).not.toBe(result);

    writeFileSync(join(repo.path, 'notes.txt'), 'mine');
    expect(await apply(slice, id)).toMatchObject({ code: 0 });
    expect(repo.git('rev-parse', 'feature')).toBe(result);
    expect(readFileSync(join(repo.path, 'src/app.ts'), 'utf8')).toBe('ok\n');
    expect(repo.git('status', '--porcelain')).toBe('?? notes.txt');
    expect(await stateOf(slice, id)).toBe('COMPLETED');
    // Once is enough.
    expect((await apply(slice, id)).code).toBe(5);
  });

  it('moves only the branch, if something else is checked out', async () => {
    const { slice, id, result } = await ready();
    slice.repo.git('switch', '--quiet', 'main');
    slice.repo.write({ 'src/app.ts': 'my work' });
    expect(await apply(slice, id)).toMatchObject({ code: 0 });
    expect(slice.repo.git('rev-parse', 'feature')).toBe(result);
    expect(readFileSync(join(slice.repo.path, 'src/app.ts'), 'utf8')).toBe('my work');
  });

  it('never touches changes of the user', async () => {
    const { slice, id } = await ready();
    const source = slice.repo.git('rev-parse', 'feature');
    slice.repo.write({ 'src/app.ts': 'my work' });
    const refused = await apply(slice, id);
    expect(refused.code).toBe(5);
    expect(refused.stderr).toContain('not committed');
    expect(slice.repo.git('rev-parse', 'feature')).toBe(source);
    expect(readFileSync(join(slice.repo.path, 'src/app.ts'), 'utf8')).toBe('my work');
    expect(await stateOf(slice, id)).toBe('READY_TO_MERGE');
  });

  it('is refused when the branch has moved', async () => {
    const { slice, id } = await ready();
    const moved = slice.repo.commit('more', { 'src/other.ts': 'new' });
    expect((await apply(slice, id)).code).toBe(5);
    expect(slice.repo.git('rev-parse', 'feature')).toBe(moved);
    expect(await stateOf(slice, id)).toBe('STALE');
  });

  it('adds the fixes to another branch as one commit, if they fit', async () => {
    const { slice, id } = await ready({
      base: { 'src/app.ts': 'BUG leak\n', 'src/b.ts': 'b\n' },
      files: { 'src/b.ts': 'changed on feature\n' },
    });
    const { repo } = slice;
    repo.git('branch', 'release', 'main');
    const before = repo.git('rev-parse', 'release');
    // It is not where the review started, so it could not end at what was reviewed.
    expect((await apply(slice, id, '--to', 'release')).code).toBe(5);
    expect(await apply(slice, id, '--to', 'release', '--cherry-pick')).toMatchObject({ code: 0 });
    expect(repo.git('rev-parse', 'release^')).toBe(before);
    expect(slice.show('release', 'src/app.ts')).toBe('ok');
    // Only the fixes, not what the reviewed branch did.
    expect(slice.show('release', 'src/b.ts')).toBe('b');
  });

  it('stops at a conflict and changes nothing', async () => {
    const { slice, id } = await ready();
    const { repo } = slice;
    repo.git('branch', 'release', 'main');
    const before = repo.git('rev-parse', 'release');
    const refused = await apply(slice, id, '--to', 'release', '--cherry-pick');
    expect(refused.code).toBe(5);
    expect(refused.stderr).toContain('both sides changed: src/app.ts');
    expect(repo.git('rev-parse', 'release')).toBe(before);
    expect(repo.git('status', '--porcelain')).toBe('');
    expect(await stateOf(slice, id)).toBe('READY_TO_MERGE');
  });

  it.each(['nothing', '../../etc', '--upload-pack=x', 'refs/tags/v1'])(
    'is refused for a target that is no branch: %s',
    async (target) => {
      const { slice, id } = await ready();
      expect((await apply(slice, id, `--to=${target}`)).code).toBe(2);
    },
  );

  // C10 of section 6 of the technical design.
  it.each([
    ['after the branch moved', true, 'COMPLETED'],
    ['before the branch moved', false, 'READY_TO_MERGE'],
  ])('that was interrupted %s is sorted out at the next start', async (_, hasMoved, state) => {
    let isDead = false;
    const { slice, id, result } = await ready({
      files,
      wrap: (deps) => ({
        ...deps,
        workspace: {
          ...deps.workspace,
          async moveBranch(request) {
            if (hasMoved) await deps.workspace.moveBranch(request);
            isDead = true;
            throw new Error('the power went out');
          },
        },
      }),
    });
    expect(slice.repo.git('rev-parse', 'feature')).not.toBe(result);
    await expect(apply(slice, id)).rejects.toThrow('unexpected error');
    expect(isDead).toBe(true);
    await slice.stop();
    await slice.launch();
    await expect.poll(() => stateOf(slice, id)).toBe(state);
  });
});

describe.skipIf(!canRunChecks)('a result', () => {
  it('can be read and exported', async () => {
    const { slice, id, result } = await ready();
    const diff = await slice.run(['jobs', 'diff', id]);
    expect(diff.stdout).toContain('-BUG leak\n+ok\n');
    expect((await slice.run(['jobs', 'diff', id, '--iteration', '1'])).stdout).toBe(diff.stdout);
    expect((await slice.run(['jobs', 'diff', id, '--iteration', '2'])).code).toBe(5);
    expect((await slice.run(['jobs', 'findings', id])).stdout).toContain('F1  VERIFIED');

    const patch = ['jobs', 'patch', id, '--output', 'fix.patch'];
    expect(await slice.run(patch)).toMatchObject({ code: 0, stderr: '' });
    expect((await slice.run(patch)).code).toBe(2);
    slice.repo.git('apply', '--index', 'fix.patch');
    expect(slice.repo.git('write-tree')).toBe(slice.repo.git('rev-parse', `${result}^{tree}`));
  });

  it('can be thrown away once the job has ended', async () => {
    const { slice, id } = await ready();
    const { worktreePath, branch } = await slice.client.get(id);
    const discard = ['jobs', 'discard', id, '--yes'];
    expect((await slice.run(discard)).code).toBe(5);
    await slice.run(['jobs', 'accept', id]);
    expect(await slice.run(discard)).toMatchObject({ code: 0 });
    expect(existsSync(worktreePath ?? '')).toBe(false);
    expect(slice.repo.git('branch', '--list', branch ?? '')).toBe('');
    expect(slice.repo.git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(await slice.run(discard)).toMatchObject({ code: 0 });
  });

  it('is cleaned up later, but not if that would lose commits', async () => {
    const { slice, id, result } = await ready();
    await slice.run(['jobs', 'accept', id]);
    const { branch, worktreePath } = await slice.client.get(id);
    expect((await slice.run(['cleanup'])).stdout).toContain('Removed the files of 0');
    // As if it were later.
    expect(await slice.client.discard(id, { branch: 'keep unless merged', confirm: true }));
    expect(existsSync(worktreePath ?? '')).toBe(false);
    expect(slice.repo.git('rev-parse', branch ?? '')).toBe(result);
  });

  it('with a commit of someone else is kept', async () => {
    const { slice, id } = await ready();
    await slice.run(['jobs', 'accept', id]);
    const { worktreePath } = await slice.client.get(id);
    const git = ['-C', worktreePath ?? '', '-c', 'user.name=x', '-c', 'user.email=x@x'];
    slice.repo.git(...git, 'commit', '--quiet', '--allow-empty', '-m', 'mine');
    const refused = await slice.run(['jobs', 'discard', id, '--yes']);
    expect(refused.code).toBe(5);
    expect(refused.stderr).toContain('did not make');
    expect(existsSync(worktreePath ?? '')).toBe(true);
  });
});
