import { expect, it } from 'vitest';
import { section } from '../support/engine/agents.js';
import { createHarness, expectReady } from '../support/engine/harness.js';

it('S02: a finding is planned, fixed, checked and verified', async () => {
  const h = createHarness({ files: { 'src/app.ts': 'a\nBUG leak\nb' } });
  await h.run();
  expectReady(h);

  expect(h.path()).toEqual(
    ['T01', 'T02', 'T03', 'T04', 'T05', 'T06', 'T08', 'T10', 'T11', 'T13', 'T15'], // section 2
  );
  // 1 + 3N runs, with N = 1.
  expect(h.roles()).toEqual(['initialReview', 'planning', 'implementation', 'followUp']);
  expect(h.provider.calls.map((c) => [c.access, c.model])).toEqual([
    ['read-only', 'gpt-6.2-sol'],
    ['read-only', expect.stringContaining('claude')],
    ['workspace-write', expect.stringContaining('claude')],
    ['read-only', expect.stringContaining('gpt')],
  ]);

  const [finding] = h.storage.findings.listByJob(h.jobId);
  expect(finding).toMatchObject({ number: 1, status: 'VERIFIED', attemptCount: 1 });
  expect(
    h.storage.findings.historyByJob(h.jobId).map((x) => [x.actor, x.fromStatus, x.toStatus]),
  ).toEqual([
    ['reviewer', null, 'OPEN'],
    ['planner', 'OPEN', 'VALIDATED'],
    ['planner', 'VALIDATED', 'IN_PROGRESS'],
    ['implementer', 'IN_PROGRESS', 'RESOLVED'],
    ['reviewer', 'RESOLVED', 'VERIFIED'],
  ]);

  const [checkpoint] = h.storage.checkpoints.listByJob(h.jobId);
  expect(checkpoint).toMatchObject({ validation: 'PASSED', parentSha: h.job().sourceCommit });
  expect(h.storage.iterations.listByJob(h.jobId)).toMatchObject([
    { number: 1, endTree: checkpoint?.tree },
  ]);
  expect(h.workspace.filesIn(h.job().worktreePath ?? '')).toEqual({ 'src/app.ts': 'a\nok\nb' });

  // The follow-up reviewer sees the change, the claims and the results.
  const followUp = h.provider.calls[3];
  if (!followUp) throw new Error('there was a follow-up review');
  const see = (title: string) => section({ request: followUp, nth: 1 }, title);
  expect(see('Diff of the whole branch')).toContain('+ok');
  expect(see('Diff of the last iteration')).toContain('-BUG leak');
  expect(see('The last plan')).toContain('leak');
  expect(see('The last report of the implementer')).toContain('F1');
  expect(see('Results of the checks')).toContain('PASSED');
});
