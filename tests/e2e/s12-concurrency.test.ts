import { describe, expect, it } from 'vitest';
import { canRunChecks, makeSlice } from '../support/slice.js';

describe.skipIf(!canRunChecks)('S12: two at once', () => {
  it('a second daemon is refused while one works, and changes nothing', async () => {
    const slice = makeSlice({
      files: { 'src/app.ts': 'BUG leak\n' },
      agents: {
        planning: async () => {
          await expect(slice.launch()).rejects.toMatchObject({ code: 'ALREADY_RUNNING' });
          return undefined;
        },
      },
    });
    expect((await slice.start()).job.state).toBe('READY_TO_MERGE');
  });

  it('two command lines that both start the daemon find the same one', async () => {
    const slice = makeSlice();
    const launch = () => slice.launch().catch(() => undefined);
    const both = await Promise.all([1, 2].map(() => slice.run(['jobs', 'list'], { launch })));
    expect(both.map(({ code }) => code)).toEqual([0, 0]);
  });

  it('two reviews of one repository do not touch each other', async () => {
    const slice = makeSlice({ files: { 'src/app.ts': 'BUG leak\n' } });
    slice.repo.git('switch', '--quiet', '--create', 'second', 'main');
    slice.repo.commit('second', { 'src/app.ts': 'BUG other\n' });
    const [first, second] = [
      await slice.start('--source', 'feature'),
      await slice.start('--source', 'second'),
    ];
    for (const { job } of [first, second]) {
      expect(job.state).toBe('READY_TO_MERGE');
      expect(slice.show(job.branch, 'src/app.ts')).toBe('ok');
    }
    expect(first.job.branch).not.toBe(second.job.branch);
    expect(first.job.worktreePath).not.toBe(second.job.worktreePath);
    expect(first.job.findings.map((f) => f.title)).toEqual(['leak']);
    expect(second.job.findings.map((f) => f.title)).toEqual(['other']);
  });
});
