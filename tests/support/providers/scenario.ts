import type { AgentRole, JobState, ReasonCode } from '@reviewloop/contracts';
import { expect } from 'vitest';
import { goodAgents } from '../engine/agents.js';
import { createHarness } from '../engine/harness.js';
import { makeRealProviders, type RealProviderOptions } from './real.js';

const MODELS = {
  codex: ['gpt-6.2-sol', 'gpt-6.1-terra'],
  claude: ['claude-opus-5-5', 'claude-sonnet-5-5'],
};

/** The whole engine with the real adapters. Only the two programs are not real. */
export async function runReal(options: Omit<RealProviderOptions, 'script'> = {}) {
  const h = createHarness({ files: { 'src/app.ts': 'a\nBUG leak\nb' } });
  const real = makeRealProviders({
    ...options,
    script: goodAgents(),
    codex: { models: MODELS.codex, ...options.codex },
    claude: { models: MODELS.claude, ...options.claude },
  });
  h.restart((deps) => ({ ...deps, providers: real.providers }));
  await h.run();
  const modelIn = (args: readonly string[]) =>
    /--model[ =](\S+)/.exec(args.join(' '))?.[1] ?? 'none';
  return {
    h,
    real,
    /** The model of each program that ran, by provider. */
    models: {
      codex: real.codexCalls().map(({ args }) => modelIn(args)),
      claude: real.claudeCalls().map(({ args }) => modelIn(args)),
    },
  };
}

const ORDER: readonly AgentRole[] = ['initialReview', 'planning', 'implementation', 'followUp'];
export type Expected = ReasonCode | 'RATE_LIMITED';

/** Stopped where it failed, for this reason, and nothing else was tried. */
export function expectStopped(
  { h, real, models }: Awaited<ReturnType<typeof runReal>>,
  role: AgentRole,
  expected: Expected,
  runs: number,
): void {
  const state: JobState = expected === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'BLOCKED';
  const reasonCode = expected === 'RATE_LIMITED' ? null : expected;
  expect(h.job()).toMatchObject({ state, reasonCode });
  expect(h.path()).not.toContain('T15');
  const before = ORDER.slice(0, ORDER.indexOf(role));
  expect(real.roles).toEqual([...before, ...Array<AgentRole>(runs).fill(role)]);
  // Every program that ran had the model that is configured for its role.
  const model = {
    initialReview: ['codex', 'gpt-6.2-sol'],
    planning: ['claude', 'claude-opus-5-5'],
    implementation: ['claude', 'claude-sonnet-5-5'],
    followUp: ['codex', 'gpt-6.1-terra'],
    finalVerification: ['codex', 'gpt-6.2-sol'],
  } as const;
  for (const provider of ['codex', 'claude'] as const) {
    const wanted = real.roles.flatMap((r) => (model[r][0] === provider ? [model[r][1]] : []));
    expect(models[provider]).toEqual(wanted);
  }
}
