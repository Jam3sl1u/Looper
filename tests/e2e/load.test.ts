import { openStorage } from '@reviewloop/storage';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SequentialIds } from '../support/ids.js';
import { canRunChecks, CHECK, makeSlice } from '../support/slice.js';

// The limits of time are generous. They notice work that grows with the history, not a slow machine.
describe.skipIf(!canRunChecks)('under load', { timeout: 180_000 }, () => {
  it('1,000 old jobs do not slow down a new one', async () => {
    const slice = makeSlice({ files: { 'src/app.ts': 'BUG leak\n' } });
    const { job: first } = await slice.start();
    await slice.run(['jobs', 'accept', first.id]);
    await slice.stop();

    const storage = openStorage({
      dataDir: join(slice.home, '.local/share/reviewloop'),
      now: () => 1,
    });
    const old = storage.jobs.get(first.id) ?? expect.fail('no job');
    const ids = new SequentialIds();
    for (let n = 0; n < 1000; n++) {
      const { id, version } = storage.jobs.insert({ ...old, id: ids.next('job') });
      storage.jobs.update(id, version, { state: 'CANCELLED', finishedAt: 1 }, 1);
    }
    storage.close();

    const begin = performance.now();
    await slice.launch();
    const { items } = await slice.client.list(100);
    expect(items).toHaveLength(100);
    expect(performance.now() - begin).toBeLessThan(5000);
    const { job } = await slice.start();
    expect(job.state).toBe('READY_TO_MERGE');
  });

  it('a change of 2,000 files and 10 MB can be reviewed, shown and applied', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 2000 }, (_, n) => [
        `src/f${n}.ts`,
        `${n} ${'x'.repeat(98)}\n`.repeat(50),
      ]),
    );
    const slice = makeSlice({ files: { ...files, 'src/app.ts': 'BUG leak\n' } });
    const { job } = await slice.start();
    expect(job).toMatchObject({ state: 'READY_TO_MERGE', findings: [{ status: 'VERIFIED' }] });
    // The agents read files themselves, so what they are sent does not grow with the change.
    for (const { prompt } of slice.provider.calls) {
      expect(prompt.system.length + prompt.task.length).toBeLessThan(1_000_000);
    }
    expect((await slice.run(['jobs', 'diff', job.id])).code).toBe(0);
    expect((await slice.run(['jobs', 'apply', job.id, '--yes'])).code).toBe(0);
    expect(slice.show('feature', 'src/app.ts')).toBe('ok');
  });

  it('eight jobs of one repository, started together, all end', async () => {
    const slice = makeSlice({
      files: { 'src/app.ts': 'BUG leak\n' },
      settings: `${CHECK}\nworkflow: { maxConcurrentJobs: 8 }`,
    });
    await slice.start();
    const results = await Promise.all(Array.from({ length: 8 }, () => slice.start()));
    const branches = new Set(results.map(({ job }) => job.branch));
    expect(branches.size).toBe(8);
    for (const { job } of results) {
      expect(job).toMatchObject({ state: 'READY_TO_MERGE', iteration: 1 });
      expect(slice.show(job.branch, 'src/app.ts')).toBe('ok');
    }
  });
});
