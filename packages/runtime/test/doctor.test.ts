import type { ProviderHealth } from '@reviewloop/contracts';
import { type ProviderAdapter, ProviderError } from '@reviewloop/core/ports';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeOpenSandbox } from '../../../tests/support/providers/claude.js';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { type DoctorDeps, runDoctor } from '../src/index.js';

const never = new AbortController().signal;

const healthy = (provider: 'codex' | 'claude'): ProviderHealth => ({
  provider,
  installed: true,
  version: '1.2.3',
  login: 'LOGGED_IN',
  billingMode: 'subscription',
  models: null,
  capabilities: {
    structuredOutput: true,
    resume: true,
    approvalCallback: true,
    reportsServedModel: true,
    reportsRateLimitReset: true,
    reportsUsage: true,
  },
  problems: [],
  checkedAt: 0,
});
const adapter = (
  id: 'codex' | 'claude',
  checkHealth: ProviderAdapter['checkHealth'],
): ProviderAdapter => ({
  id,
  capabilities: () => healthy(id).capabilities,
  checkHealth,
  run: () => Promise.reject(new Error('the doctor must not run an agent')),
});

/** The open sandbox does not hold, so most tests use one that cannot be tried. */
const missing = {
  ...makeOpenSandbox(),
  check: () => ({ ok: false, problems: [{ detail: 'no bwrap', remedy: 'Install it' }] }),
};

function setup(change: Partial<DoctorDeps> & { codex?: Partial<ProviderHealth> } = {}) {
  const home = makeTmpDir();
  const { codex, ...rest } = change;
  const deps: DoctorDeps = {
    platform: 'linux',
    nodeVersion: '22.13.0',
    home,
    env: { PATH: process.env['PATH'], HOME: home },
    providers: {
      codex: adapter('codex', () => Promise.resolve({ ...healthy('codex'), ...codex })),
      claude: adapter('claude', () => Promise.resolve(healthy('claude'))),
    },
    sandbox: missing,
    redact: (text) => text.replaceAll('hunter2', '[redacted]'),
    ...rest,
  };
  const configDir = join(home, '.config/reviewloop');
  mkdirSync(configDir, { recursive: true });
  return {
    home,
    config: (text: string) => {
      writeFileSync(join(configDir, 'config.yaml'), `version: 1\n${text}`);
    },
    run: async (signal = never) => {
      const report = await runDoctor(deps, signal);
      const about = (name: string) => report.items.filter((item) => item.name === name);
      return { ...report, about };
    },
  };
}

describe('the doctor', () => {
  it('says what it found, and a remedy for everything that is wrong', async () => {
    const report = await setup().run();
    expect(report.about('Node.js')).toMatchObject([{ status: 'ok' }]);
    expect(report.about('Git')).toMatchObject([{ status: 'ok' }]);
    expect(report.about('Configuration')).toMatchObject([{ message: 'profile standard' }]);
    expect(report.about('Codex')).toMatchObject([{ status: 'ok' }]);
    expect(report.about('Claude')).toMatchObject([{ status: 'ok' }]);
    expect(report.about('Claude')[0]?.message).toContain('1.2.3, paid by subscription, claude-');
    expect(report.about('Environment')).toMatchObject([{ status: 'ok' }]);
    expect(report.about('Sandbox')).toEqual([
      { name: 'Sandbox', status: 'failed', message: 'no bwrap', remedy: 'Install it' },
    ]);
    expect(report.ok).toBe(false);
    for (const { status, remedy } of report.items) expect(remedy === null).toBe(status === 'ok');
  });

  it.each(['20.19.0', '22.12.9', '23.1.0', '25.0.0'])('refuses Node.js %s', async (nodeVersion) => {
    const { about } = await setup({ nodeVersion }).run();
    expect(about('Node.js')).toMatchObject([{ status: 'failed' }]);
  });

  it('notices a missing Git, and a system that is not supported', async () => {
    const report = await setup({ env: { PATH: '/none' }, platform: 'win32' }).run();
    expect(report.about('Git')).toMatchObject([{ status: 'failed' }]);
    expect(report.about('Platform')).toMatchObject([{ status: 'failed' }]);
  });

  it('notices a sandbox that is installed but does not hold', async () => {
    const { about } = await setup({ sandbox: makeOpenSandbox() }).run();
    expect(about('Sandbox').length).toBeGreaterThan(0);
    expect(about('Sandbox').every(({ status }) => status === 'failed')).toBe(true);
  });

  it('notices a data directory that others can read, or that is a file', async () => {
    const t = setup();
    const data = join(t.home, '.local/share/reviewloop');
    mkdirSync(data, { recursive: true });
    chmodSync(data, 0o755);
    const [open] = (await t.run()).about('Data directory');
    expect(open).toMatchObject({ status: 'failed', remedy: `Run: chmod 700 '${data}'` });
    chmodSync(data, 0o700);
    expect((await t.run()).about('Data directory')).toMatchObject([{ status: 'ok' }]);

    const other = setup();
    mkdirSync(join(other.home, '.local/share'), { recursive: true });
    writeFileSync(join(other.home, '.local/share/reviewloop'), '');
    expect((await other.run()).about('Data directory')).toMatchObject([{ status: 'failed' }]);
  });

  it('names every mistake in the configuration, and then checks no provider', async () => {
    const t = setup();
    t.config('workflow: { maxIterations: 0 }\nlimits: { maxChangedFiles: x }\n');
    const report = await t.run();
    expect(report.about('Configuration')).toHaveLength(2);
    expect(report.about('Providers')).toMatchObject([{ status: 'warning' }]);
    expect(report.about('Codex')).toEqual([]);
  });

  it.each<[string, Partial<ProviderHealth>, RegExp, RegExp]>([
    ['no login', { login: 'LOGGED_OUT', billingMode: null }, /not logged in/, /codex login/],
    ['another way to pay', { billingMode: 'apiKey' }, /would bill by apiKey/, /billingMode/],
    ['an unknown login', { login: 'AMBIGUOUS' }, /not recognized/, /codex login/],
    ['a missing model', { models: [{ id: 'x', efforts: ['high'] }] }, /not offer/, /agents/],
    ['a missing program', { installed: false }, /not installed/, /Install/],
  ])('reports %s', async (_, codex, message, remedy) => {
    const { about } = await setup({ codex }).run();
    const [item] = about('Codex');
    expect(item?.status).toBe('failed');
    expect(item?.message).toMatch(message);
    expect(item?.remedy).toMatch(remedy);
  });

  it('survives a provider that fails or does not answer, and redacts', async () => {
    const codex = adapter('codex', () =>
      Promise.reject(new ProviderError('CAPABILITY_MISSING', 'no program for hunter2')),
    );
    const claude = adapter(
      'claude',
      (_, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new ProviderError('CANCELLED', 'stopped'));
          });
        }),
    );
    const t = setup({ providers: { codex, claude } });
    t.config('timeouts: { healthProbe: 1s }\n');
    const { about } = await t.run();
    expect(about('Codex')).toMatchObject([{ message: 'no program for [redacted]' }]);
    expect(about('Claude')).toMatchObject([{ message: 'it did not answer in time' }]);
  });

  it('names variables that could change who pays, without their values', async () => {
    const env = {
      PATH: process.env['PATH'],
      ANTHROPIC_API_KEY: 'secret-value',
      OPENAI_API_KEY: 'y',
    };
    const t = setup({ env });
    const report = await t.run();
    expect(report.about('Environment')).toMatchObject([
      { status: 'warning', message: 'agents will not see ANTHROPIC_API_KEY, OPENAI_API_KEY' },
    ]);
    expect(JSON.stringify(report)).not.toContain('secret-value');
    t.config('providers: { claude: { billingMode: apiKey } }\n');
    const [item] = (await t.run()).about('Environment');
    expect(item?.message).toBe('agents will not see OPENAI_API_KEY');
  });

  it('stops when asked', async () => {
    await expect(setup().run(AbortSignal.abort())).rejects.toThrow();
  });
});
