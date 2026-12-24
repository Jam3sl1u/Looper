import { answer, type FakeCall } from '@reviewloop/provider-fake';
import { describe, expect, it } from 'vitest';
import { openFindings, planOf, reviewOf } from '../support/engine/agents.js';
import { createHarness, expectReady } from '../support/engine/harness.js';

const USER = { actor: 'ada', client: 'cli' } as const;
const FILES = { 'src/app.ts': 'BUG phantom' };

/** Answers every dispute the same way. */
const judge = (assessment: 'DISPUTE_ACCEPTED' | 'DISPUTE_REJECTED') => (call: FakeCall) =>
  openFindings(call).some((f) => f.disputedByPlanner !== null)
    ? answer(
        reviewOf(call, {
          verdict: assessment === 'DISPUTE_ACCEPTED' ? 'READY_TO_MERGE' : 'CHANGES_REQUIRED',
          findings: [],
          previousFindings: openFindings(call).map((f) => ({
            findingId: f.id,
            assessment,
            evidence: 'I looked at it',
          })),
        }),
      )
    : undefined;

describe('S04: a finding that the planner rejects', () => {
  it('is closed when a reviewer agrees, and nothing is implemented', async () => {
    const h = createHarness({
      files: FILES,
      agents: {
        planning: (call) => answer(planOf(call, () => 'FALSE_POSITIVE')),
        followUp: judge('DISPUTE_ACCEPTED'),
      },
    });
    await h.run();
    expectReady(h);
    expect(h.findings()).toEqual([['phantom', 'REJECTED']]);
    // An iteration of disputes only takes two runs.
    expect(h.roles()).toEqual(['initialReview', 'planning', 'followUp']);
  });

  const disputed = async () => {
    const h = createHarness({
      files: FILES,
      agents: {
        planning: (call) =>
          call.nth <= 2 ? answer(planOf(call, () => 'FALSE_POSITIVE')) : undefined,
        followUp: judge('DISPUTE_REJECTED'),
      },
    });
    await h.run();
    const [question] = h.storage.questions.listByJob(h.jobId);
    if (!question) throw new Error('the user was not asked');
    return { h, question };
  };

  it('goes to the user when the reviewer maintains it twice', async () => {
    const { h, question } = await disputed();
    expect(h.job()).toMatchObject({ state: 'AWAITING_HUMAN_INPUT', iteration: 2 });
    expect(h.roles()).not.toContain('implementation');
    expect(h.findings()).toEqual([['phantom', 'NEEDS_INPUT']]);
    expect(question.topicKey).toBe('engine-dispute-f1');
    expect(question.question.choices.map((c) => c.id)).toEqual(['fix', 'reject', 'defer']);
    expect(question.question.context).toContain('because of phantom');
    expect(() => h.engine.answer(question.id, { text: 'hm' }, USER)).toThrow('one of the choices');
  });

  it.each([
    ['reject', 'REJECTED'],
    ['defer', 'DEFERRED'],
  ])('stays closed when the user says %s, even if it is reported again', async (choice, status) => {
    const { h, question } = await disputed();
    h.engine.answer(question.id, { choiceId: choice }, USER);
    await h.run();
    expectReady(h);
    expect(h.findings()).toEqual([['phantom', status]]);
    expect(h.roles()).not.toContain('implementation');
  });

  it('is fixed when the user says so, and the planner cannot refuse again', async () => {
    const { h, question } = await disputed();
    h.engine.answer(question.id, { choiceId: 'fix' }, USER);
    await h.run();
    expectReady(h);
    expect(h.findings()).toEqual([['phantom', 'VERIFIED']]);
  });
});
