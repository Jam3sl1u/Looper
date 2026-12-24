import { answer, type FakeCall } from '@reviewloop/provider-fake';
import { describe, expect, it } from 'vitest';
import { type Behavior, reviewOf } from '../support/engine/agents.js';
import { CHECKS, createHarness, expectReady } from '../support/engine/harness.js';

const settings = `${CHECKS}\nagents: { finalVerification: { policy: always } }`;
/** Reviewers that overlook everything, so that only the final one finds the bugs. */
const blind = (call: FakeCall) =>
  answer(
    reviewOf(call, {
      verdict: 'READY_TO_MERGE',
      findings: [],
      previousFindings: reviewOf(call).previousFindings,
    }),
  );

describe('S13: a defect found by the final review', () => {
  const agents: Behavior = { initialReview: blind };

  it('starts another iteration, and the new content is verified again', async () => {
    const h = createHarness({ files: { 'src/app.ts': 'BUG deep' }, settings, agents });
    await h.run();
    expectReady(h);
    expect(h.roles()).toEqual([
      'initialReview',
      'finalVerification',
      'planning',
      'implementation',
      'followUp',
      'finalVerification',
    ]);
    expect(h.path()).toContain('T14');
    expect(h.job()).toMatchObject({ iteration: 1, finalReviewCount: 2 });
    expect(h.findings()).toEqual([['deep', 'VERIFIED']]);
  });

  it('respects the limit of final reviews', async () => {
    const h = createHarness({
      files: { 'src/app.ts': 'BUG deep' },
      settings: `${settings}\nlimits: { maxFinalReviews: 1 }`,
      agents,
    });
    expect(await h.run()).toMatchObject({ state: 'BLOCKED', reasonCode: 'FINAL_REVIEW_LIMIT' });
    h.engine.resume(h.jobId, { kind: 'RAISE_LIMIT', limit: 'maxFinalReviews', value: 2 });
    await h.run();
    expectReady(h);
  });
});
