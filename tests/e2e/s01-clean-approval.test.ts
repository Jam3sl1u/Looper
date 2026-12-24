import { expect, it } from 'vitest';
import { CHECKS, createHarness, expectReady } from '../support/engine/harness.js';

it('S01: a branch without problems is ready after one review', async () => {
  const h = createHarness();
  await h.run();
  expectReady(h);
  expect(h.roles()).toEqual(['initialReview']);
  expect(h.storage.checkpoints.listByJob(h.jobId)).toEqual([]);
  expect(await h.engine.accept(h.jobId)).toMatchObject({ state: 'COMPLETED' });
});

it('S01: a profile that always wants an independent look gets it, once', async () => {
  const h = createHarness({
    settings: `${CHECKS}\nagents: { finalVerification: { policy: always } }`,
  });
  await h.run();
  expectReady(h);
  expect(h.roles()).toEqual(['initialReview', 'finalVerification']);
  expect(h.job().finalReviewCount).toBe(1);
});
