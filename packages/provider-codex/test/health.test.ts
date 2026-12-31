import type { BillingMode } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import { type CodexPlan, makeCodexProgram } from '../../../tests/support/providers/codex.js';
import { checkCodex, codexEnv, findCodex, parseLogin, parseModels } from '../src/index.js';

const ENV = { PATH: process.env['PATH'], HOME: '/home/ada' };
function check(
  plan: CodexPlan = {},
  configured: BillingMode = 'subscription',
  source: Record<string, string | undefined> = ENV,
  signal = new AbortController().signal,
) {
  const { program } = makeCodexProgram(plan);
  return checkCodex({
    program,
    env: codexEnv(source, configured, program),
    configured,
    source,
    now: 7,
    signal,
  });
}

describe('checkCodex', () => {
  it('reports login, version, models and efforts', async () => {
    expect(await check()).toMatchObject({
      provider: 'codex',
      installed: true,
      version: '0.180.0',
      login: 'LOGGED_IN',
      billingMode: 'subscription',
      // Effort levels that ReviewLoop does not know are left out.
      models: [{ id: 'gpt-test', efforts: ['low', 'medium', 'high'] }],
      problems: [],
      checkedAt: 7,
    });
  });

  it('counts a key in the environment only if API billing is configured', async () => {
    const source = { ...ENV, CODEX_API_KEY: 'key' };
    expect(await check({}, 'subscription', source)).toMatchObject({ billingMode: 'subscription' });
    expect(await check({}, 'apiKey', source)).toMatchObject({ billingMode: 'apiKey' });
    expect(await check({}, 'apiKey')).toMatchObject({ billingMode: 'subscription' });
  });

  it('never shows a part of a key', async () => {
    const health = await check({ login: 'API key configured - abcdefgh***wxyz' });
    expect(health.billingMode).toBe('apiKey');
    expect(JSON.stringify(health)).not.toMatch(/abcdefgh|wxyz/);
  });

  it('reports a program that does not start', async () => {
    const program = { command: ['/no/codex'], root: '/no', pathDirs: [] };
    const health = await checkCodex({
      program,
      env: {},
      configured: 'subscription',
      source: {},
      now: 0,
      signal: new AbortController().signal,
    });
    expect(health).toMatchObject({ installed: false, login: 'AMBIGUOUS', models: null });
  });

  it('stops when asked', async () => {
    await expect(check({}, 'subscription', ENV, AbortSignal.abort())).rejects.toMatchObject({
      kind: 'CANCELLED',
    });
  });
});

describe('parseLogin', () => {
  const login = (stderr: string, exitCode: number | null = 0) =>
    parseLogin({ stdout: '', stderr, exitCode });

  it.each([
    ['Logged in using ChatGPT', 0, 'LOGGED_IN', 'subscription'],
    ['warning: something\nLogged in using ChatGPT', 0, 'LOGGED_IN', 'subscription'],
    ['Logged in using an API key - sk-***', 0, 'LOGGED_IN', 'apiKey'],
    ['Not logged in', 1, 'LOGGED_OUT', null],
    ['Logged in using access token', 0, 'AMBIGUOUS', null],
    ['Logged in using Amazon Bedrock API key', 0, 'AMBIGUOUS', null],
    ['Logged in using ChatGPT Enterprise', 0, 'AMBIGUOUS', null],
    ['Logged in using ChatGPT\nAPI key configured - x', 0, 'AMBIGUOUS', null],
    ['Logged in using ChatGPT', 1, 'AMBIGUOUS', null],
    ['', 0, 'AMBIGUOUS', null],
    ['', null, 'AMBIGUOUS', null],
  ])('%j with exit code %s is %s', (text, exitCode, state, billingMode) => {
    expect(login(text, exitCode)).toEqual({ login: state, billingMode });
  });
});

it.each(['', 'null', '{}', '{"models":[{"slug":""}]}', 'text'])(
  'parseModels does not guess from %j',
  (text) => {
    expect(parseModels(text)).toBeNull();
  },
);

it('a test cannot find a real program', () => {
  expect(process.env['REVIEWLOOP_NO_PROVIDERS']).toBe('1');
  expect(() => findCodex()).toThrow('disabled');
});
