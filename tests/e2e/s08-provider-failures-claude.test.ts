import type { ReasonCode } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import {
  assistant,
  claudeFailure,
  type ClaudePlan,
  claudeResult,
  type ClaudeRun,
  rateLimit,
} from '../support/providers/claude.js';
import { type Expected, expectStopped, runReal } from '../support/providers/scenario.js';

describe('S08: a failure of a provider stops the job with its reason', () => {
  const ends = claudeResult({ structured_output: {} });
  const claudeCases: [string, ClaudeRun, Expected, number][] = [
    ['no login', claudeFailure('authentication_failed', 'Log in'), 'NOT_AUTHENTICATED', 1],
    ['no credits', claudeFailure('billing_error', 'Pay'), 'PAID_OVERAGE_DETECTED', 1],
    ['a missing model', claudeFailure('model_not_found', 'No'), 'MODEL_UNAVAILABLE', 1],
    ['a usage limit', claudeFailure('rate_limit', 'Wait'), 'RATE_LIMITED', 1],
    [
      'charges beyond the plan',
      { messages: [rateLimit({ status: 'allowed', isUsingOverage: true }), ends] },
      'PAID_OVERAGE_DETECTED',
      1,
    ],
    [
      'another model',
      { messages: [assistant('Hi', { model: 'claude-haiku-5-5' }), ends] },
      'MODEL_SUBSTITUTED',
      1,
    ],
    [
      'more tools than allowed',
      { init: { tools: ['Read', 'Bash'] }, messages: [ends] },
      'POLICY_VIOLATION',
      1,
    ],
    ['a key', { init: { apiKeySource: 'user' }, messages: [ends] }, 'AUTH_MODE_MISMATCH', 1],
    // It may pass by itself.
    ['an overloaded service', claudeFailure('overloaded', 'Busy'), 'PROVIDER_ERROR', 3],
    ['a crash', { messages: [], stderr: 'panic', exit: 101 }, 'PROVIDER_ERROR', 1],
    ['an empty report', { messages: [ends] }, 'INVALID_AGENT_OUTPUT', 3],
  ];
  it.each(claudeCases)('Claude: %s while planning', async (_, step, expected, runs) => {
    const result = await runReal({ instead: { planning: step } });
    expectStopped(result, 'planning', expected, runs);
  });
  it.each(claudeCases)('Claude: %s while implementing', async (_, step, expected, runs) => {
    const result = await runReal({ instead: { implementation: step } });
    expectStopped(result, 'implementation', expected, runs);
  });
});

// Every provider is checked before the first run, so nothing is used in vain.
describe('S08: what is wrong before a run stops the job without one', () => {
  const login = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' };
  it.each<[string, ClaudePlan, ReasonCode]>([
    ['is logged out', { auth: { loggedIn: false } }, 'NOT_AUTHENTICATED'],
    ['would bill a key', { auth: { ...login, authMethod: 'api_key' } }, 'AUTH_MODE_MISMATCH'],
    ['has an unknown login', { auth: { ...login, authMethod: 'new' } }, 'AUTH_AMBIGUOUS'],
    ['uses another service', { auth: { ...login, apiProvider: 'bedrock' } }, 'AUTH_AMBIGUOUS'],
    ['lacks the model', { models: ['claude-other'] }, 'MODEL_UNAVAILABLE'],
  ])('Claude %s', async (_, claude, reason) => {
    const { h, models } = await runReal({ claude });
    expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: reason });
    expect(models).toEqual({ codex: [], claude: [] });
  });
});
