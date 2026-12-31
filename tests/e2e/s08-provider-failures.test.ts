import type { ReasonCode } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import { expectReady } from '../support/engine/harness.js';
import {
  codexFailure,
  type CodexPlan,
  type CodexRun,
  DONE,
  say,
  THREAD,
} from '../support/providers/codex.js';
import { type Expected, expectStopped, runReal } from '../support/providers/scenario.js';

it('S02 ends the same with the real adapters', async () => {
  const { h, real, models } = await runReal();
  expectReady(h);
  expect(real.roles).toEqual(['initialReview', 'planning', 'implementation', 'followUp']);
  expect(models).toEqual({
    codex: ['gpt-6.2-sol', 'gpt-6.1-terra'],
    claude: ['claude-opus-5-5', 'claude-sonnet-5-5'],
  });
  expect(h.workspace.filesIn(h.job().worktreePath ?? '')).toEqual({ 'src/app.ts': 'a\nok\nb' });
});

describe('S08: a failure of a provider stops the job with its reason', () => {
  const usageLimit = "You've hit your usage limit. Try again later. usage_limit_reached";
  const codexCases: [string, CodexRun, Expected, number][] = [
    ['an expired login', codexFailure('401 Unauthorized: token_expired'), 'NOT_AUTHENTICATED', 1],
    ['a usage limit', codexFailure(usageLimit), 'RATE_LIMITED', 1],
    ['a missing model', codexFailure('model_not_found'), 'MODEL_UNAVAILABLE', 1],
    // It may pass by itself.
    ['an overloaded service', codexFailure('server_overloaded'), 'PROVIDER_ERROR', 3],
    ['something unknown', codexFailure('What?'), 'PROVIDER_ERROR', 1],
    ['a crash', { lines: [THREAD], stderr: 'panic', exit: 101 }, 'PROVIDER_ERROR', 1],
    // Two corrections are asked for first.
    ['praise, but no report', { lines: [THREAD, say('Ready!'), DONE] }, 'INVALID_AGENT_OUTPUT', 3],
  ];
  it.each(codexCases)('Codex: %s in the first review', async (_, step, expected, runs) => {
    const result = await runReal({ instead: { initialReview: step } });
    expectStopped(result, 'initialReview', expected, runs);
  });
  it.each(codexCases)('Codex: %s in the follow-up review', async (_, step, expected, runs) => {
    const result = await runReal({ instead: { followUp: step } });
    expectStopped(result, 'followUp', expected, runs);
  });
});

describe('S08: what is wrong before a run stops the job without one', () => {
  it.each<[string, CodexPlan, ReasonCode]>([
    ['is logged out', { login: 'Not logged in', loginExit: 1 }, 'NOT_AUTHENTICATED'],
    ['would bill a key', { login: 'Logged in using an API key - x***y' }, 'AUTH_MODE_MISMATCH'],
    ['has an unknown login', { login: 'Logged in by magic' }, 'AUTH_AMBIGUOUS'],
    ['lacks the model', { models: ['gpt-other'] }, 'MODEL_UNAVAILABLE'],
  ])('Codex %s', async (_, codex, reason) => {
    const { h, models } = await runReal({ codex });
    expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: reason });
    expect(models).toEqual({ codex: [], claude: [] });
  });
});
