import type { AgentRole } from '@reviewloop/contracts';
import { answer, type FakeCall } from '@reviewloop/provider-fake';
import { expect, it } from 'vitest';
import { type Behavior, planOf, question, reportOf, reviewOf } from '../support/engine/agents.js';
import { CHECKS, createHarness, expectReady } from '../support/engine/harness.js';

const ask = { questions: [question()] };
const asking: Record<AgentRole, (call: FakeCall) => unknown> = {
  initialReview: (call) => reviewOf(call, { verdict: 'NEEDS_INPUT', ...ask }),
  planning: (call) =>
    planOf(call, () => 'NEEDS_CLARIFICATION', { questions: [question({ findingId: 'F1' })] }),
  implementation: (call) => reportOf(call, { outcome: 'PARTIAL', addressed: [], ...ask }),
  followUp: (call) => reviewOf(call, { verdict: 'NEEDS_INPUT', ...ask }),
  finalVerification: (call) => reviewOf(call, { verdict: 'NEEDS_INPUT', ...ask }),
};

it.each([
  ['initialReview', 'INITIAL_REVIEW'],
  ['planning', 'PLANNING'],
  ['implementation', 'IMPLEMENTING'],
  ['followUp', 'FOLLOW_UP_REVIEW'],
  ['finalVerification', 'FINAL_VERIFICATION'],
] as const)(
  'S05: a question of %s survives a restart, and the answer resumes the stage',
  async (role, stage) => {
    const agents: Behavior = {
      [role]: (call: FakeCall) => (call.nth === 1 ? answer(asking[role](call)) : undefined),
    };
    const h = createHarness({
      files: { 'src/app.ts': 'BUG leak' },
      settings: `${CHECKS}\nagents: { finalVerification: { policy: always } }`,
      agents,
    });
    expect(await h.run()).toMatchObject({ state: 'AWAITING_HUMAN_INPUT', resumeState: stage });
    h.restart();
    // Waiting costs nothing.
    const calls = h.roles().length;
    await h.run();
    expect(h.roles()).toHaveLength(calls);

    const [asked] = h.storage.questions.listByJob(h.jobId);
    expect(asked).toMatchObject({ topicKey: 'token-lifetime', status: 'OPEN', blocking: true });
    h.engine.answer(asked?.id ?? '', { choiceId: 'short' }, { actor: 'ada', client: 'vscode' });
    await h.run();
    expectReady(h);
    expect(h.roles()[calls]).toBe(role);
    expect(h.provider.calls[calls]?.prompt.task).toContain('- token-lifetime: option 1');
  },
);
