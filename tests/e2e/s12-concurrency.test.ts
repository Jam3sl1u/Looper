import { describe, expect, it } from 'vitest';
import { canRunChecks, makeSlice } from '../support/slice.js';

describe.skipIf(!canRunChecks)('S12: two at once', () => {
  it('a second engine is refused while one works, and changes nothing', async () => {
    const slice = makeSlice({
      files: { 'src/app.ts': 'BUG leak\n' },
      agents: {
        planning: async () => {
          const second = await slice.run(['jobs', 'list']);
          expect(second).toMatchObject({ code: 5, stdout: '' });
          return undefined;
        },
      },
    });
    expect((await slice.start()).job.state).toBe('READY_TO_MERGE');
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
