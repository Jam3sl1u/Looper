import { answer } from '@reviewloop/provider-fake';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { reportOf } from '../support/engine/agents.js';
import { createHarness, expectReady } from '../support/engine/harness.js';

it('S03: each round finds something else, and findings keep their numbers', async () => {
  const states = ['BUG two\nx', 'y\nBUG three', 'clean'];
  const h = createHarness({
    files: { 'src/app.ts': 'BUG one' },
    agents: {
      implementation: (call) => ({
        ...answer(reportOf(call)),
        edit: (dir) => {
          writeFileSync(join(dir, 'src/app.ts'), states[call.nth - 1] ?? '');
        },
      }),
    },
  });
  await h.run();
  expectReady(h);
  expect(h.job().iteration).toBe(3);
  expect(h.roles()).toHaveLength(1 + 3 * 3);
  expect(h.storage.findings.listByJob(h.jobId)).toMatchObject([
    { number: 1, title: 'one', status: 'VERIFIED' },
    { number: 2, title: 'two', status: 'VERIFIED' },
    { number: 3, title: 'three', status: 'VERIFIED' },
  ]);
  const commits = h.storage.checkpoints.listByJob(h.jobId).map((c) => c.commitSha);
  expect(h.workspace.checkpointsOf(h.job().worktreePath ?? '')).toEqual(commits.toReversed());
});

it('S03: a fix that did not work is the same finding, tried again', async () => {
  const h = createHarness({
    files: { 'src/app.ts': 'BUG one' },
    agents: {
      implementation: (call) => ({
        ...answer(reportOf(call)),
        edit: (dir) => {
          writeFileSync(join(dir, 'src/app.ts'), call.nth === 1 ? 'moved\nBUG one' : 'ok');
        },
      }),
    },
  });
  await h.run();
  expectReady(h);
  expect(h.storage.findings.listByJob(h.jobId)).toMatchObject([
    { number: 1, status: 'VERIFIED', attemptCount: 2 },
  ]);
});
