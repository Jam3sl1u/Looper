import type { BillingMode } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import { makeClaudeProgram, makeOpenSandbox } from '../../../tests/support/providers/claude.js';
import { createClaudeAdapter, parseAuthStatus } from '../src/index.js';

const PLAN = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' };
const never = new AbortController().signal;

function check(plan: object = {}, configured: BillingMode = 'subscription', signal = never) {
  const { program, calls, lastPid } = makeClaudeProgram(plan);
  const adapter = createClaudeAdapter({
    env: { PATH: process.env['PATH'], HOME: '/home/ada' },
    sandbox: makeOpenSandbox(),
    redact: String,
    now: () => 7,
    program,
  });
  return { health: adapter.checkHealth(configured, signal), calls, lastPid };
}

describe('checkHealth', () => {
  it('reports login, version and models without a prompt', async () => {
    const { health, calls } = check();
    expect(await health).toMatchObject({
      provider: 'claude',
      installed: true,
      version: '2.1.357',
      login: 'LOGGED_IN',
      billingMode: 'subscription',
      models: [
        { id: 'test', efforts: ['low', 'medium', 'high'] },
        { id: 'claude-test', efforts: ['low', 'medium', 'high'] },
      ],
      problems: [],
      checkedAt: 7,
    });
    expect(calls()).toEqual([]);
  });

  it('leaves no process behind', async () => {
    const { health, lastPid } = check({ recordPid: true });
    await health;
    expect(() => process.kill(lastPid(), 0)).toThrow('ESRCH');
  });

  it('asks for nothing more when nobody is logged in', async () => {
    expect(await check({ auth: { loggedIn: false } }).health).toMatchObject({
      installed: true,
      login: 'LOGGED_OUT',
      models: null,
    });
  });

  it('stops when asked', async () => {
    await expect(check({}, 'subscription', AbortSignal.abort()).health).rejects.toMatchObject({
      kind: 'CANCELLED',
    });
  });

  it('reports a program that does not start, or is missing', async () => {
    const options = {
      env: {},
      sandbox: makeOpenSandbox(),
      redact: String,
      now: () => 0,
    };
    const broken = createClaudeAdapter({ ...options, program: '/no/claude' });
    expect(await broken.checkHealth('subscription', never)).toMatchObject({
      installed: false,
      login: 'AMBIGUOUS',
    });
    const missing = createClaudeAdapter({ ...options, env: process.env });
    await expect(missing.checkHealth('subscription', never)).rejects.toMatchObject({
      kind: 'CAPABILITY_MISSING',
    });
  });
});

describe('parseAuthStatus', () => {
  const parse = (status: unknown) => parseAuthStatus(JSON.stringify(status));
  it.each([
    [PLAN, 'LOGGED_IN', 'subscription'],
    [{ ...PLAN, authMethod: 'api_key' }, 'LOGGED_IN', 'apiKey'],
    [{ loggedIn: false, authMethod: 'none' }, 'LOGGED_OUT', null],
    [{ ...PLAN, authMethod: 'oauth_token' }, 'AMBIGUOUS', null],
    [{ ...PLAN, apiProvider: 'bedrock' }, 'AMBIGUOUS', null],
    [{ loggedIn: true }, 'AMBIGUOUS', null],
    [{}, 'AMBIGUOUS', null],
  ])('%j is %s', (status, login, billingMode) => {
    expect(parse(status)).toMatchObject({ login, billingMode });
  });

  it('shows the unknown value, but no account detail', () => {
    const { problems } = parse({ ...PLAN, authMethod: 'new\u001b[2J', email: 'ada@example.com' });
    expect(problems[0]?.message).toBe('unknown kind of login (new??2J, firstParty)');
    expect(parseAuthStatus('not JSON').login).toBe('AMBIGUOUS');
  });
});
