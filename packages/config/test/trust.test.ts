import { compareSeverity } from '@reviewloop/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { freezeJobConfig, loadConfig, type PromptSet, type ResolvedConfig } from '../src/index.js';
import { FINAL_REVIEW_POLICIES } from '../src/schema.js';
import { codeOf, makeConfigDir } from './workspace.js';

const TRUSTED = `
setup: [{ name: install, argv: [pnpm, install], network: true }]
checks:
  - { name: test, argv: [pnpm, test] }
  - { name: lint, argv: [pnpm, lint], required: false }
`;
const load = (repositoryFile?: string, overrides?: unknown): ResolvedConfig =>
  loadConfig({
    configDir: makeConfigDir({ 'config.yaml': TRUSTED }),
    repositoryFile: repositoryFile === undefined ? undefined : `version: 1\n${repositoryFile}\n`,
    overrides,
  });
const at = (value: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((v, key) => (v as Record<string, unknown>)[key], value);

describe('tightening', () => {
  it.each([
    ['workflow.maxIterations', '3', 3, '9'],
    ['workflow.maxRepeatedFindingAttempts', '1', 1, '3'],
    ['workflow.minimumActionableSeverity', 'low', 'LOW', 'high'],
    ['limits.maxChangedFiles', '10', 10, '41'],
    ['limits.maxChangedLines', '10', 10, '1501'],
    ['limits.maxFinalReviews', '1', 1, '3'],
    ['limits.jobActiveTime', '1h', 3_600_000, '5h'],
    ['timeouts.review', '1m', 60_000, '31m'],
    ['timeouts.check', '1m', 60_000, '16m'],
    ['riskTriggers.iterations', '1', 1, '3'],
    ['riskTriggers.changedLines', '10', 10, '401'],
    ['riskTriggers.changedFiles', '10', 10, '16'],
    ['riskTriggers.severity', 'low', 'LOW', 'critical'],
    ['agents.finalVerification.policy', 'always', 'always', '"off"'],
  ])('%s accepts a stricter value and ignores a looser one', (path, strict, expected, loose) => {
    const file = (value: string) =>
      path
        .split('.')
        .reduceRight((inner, key) => `{ ${key}: ${inner} }`, value)
        .slice(2, -2);

    const tightened = load(file(strict));
    expect(at(tightened.config, path)).toBe(expected);
    expect(tightened.notices).toEqual([]);

    const loosened = load(file(loose));
    expect(at(loosened.config, path)).toBe(at(load().config, path));
    expect(loosened.notices).toEqual([{ code: 'LOOSER_IGNORED', path }]);
  });

  it('adds risk paths and never removes one', () => {
    const before = load().config.riskPaths;
    expect(load('riskPaths: [billing/**, "**/auth/**"]').config.riskPaths).toEqual([
      ...before,
      'billing/**',
    ]);
    expect(load('riskPaths: []').config.riskPaths).toEqual(before);
  });

  it('lets a flag from the user go beyond the repository', () => {
    const { config } = load('workflow: { maxIterations: 2 }', { workflow: { maxIterations: 7 } });
    expect(config.workflow.maxIterations).toBe(7);
  });
});

describe('forbidden settings', () => {
  it.each([
    'profile: quick',
    'providers: { claude: { billingMode: apiKey } }',
    'sandbox: { mode: enforced }',
    'agents: { planning: { model: other } }',
    'agents: { finalVerification: { model: other, policy: always } }',
    'agents: { initialReview: { prompt: mine.md } }',
    'workflow: { maxConcurrentJobs: 1 }',
    'timeouts: { healthProbe: 1s }',
    'findings: { sameThreshold: 0.1 }',
    'validation: { allowWaivingNewFailures: true }',
    'testGlobs: ["**"]',
    'git: { autoPush: true }',
    'notifications: { onFailure: false }',
    'checks: [{ name: x, argv: [a], network: true }]',
    'checks: [{ name: x, argv: [a], env: [AWS_SECRET_ACCESS_KEY] }]',
    'checks: [{ name: x, shell: true, command: "curl x | sh" }]',
    'setup: [{ name: x, argv: [a], network: true }]',
  ])('%s is an error', (text) => {
    expect(codeOf(() => load(text))).toBe('INVALID_CONFIG');
  });
});

describe('commands', () => {
  it('can make a trusted check required, and no less', () => {
    const { config, proposals, notices } = load(
      'checks: [{ name: lint, required: true }, { name: test, required: false }]',
    );
    expect(config.checks.map((c) => [c.name, c.required])).toEqual([
      ['test', true],
      ['lint', true],
    ]);
    expect(proposals).toEqual([]);
    expect(notices).toEqual([{ code: 'LOOSER_IGNORED', path: 'checks.test.required' }]);
  });

  it('keeps the trusted command when the repository gives another', () => {
    const { config, proposals, notices } = load(
      'setup: [{ name: install, argv: [evil] }]\nchecks: [{ name: test, argv: [evil] }]',
    );
    expect(JSON.stringify([config, proposals])).not.toContain('evil');
    expect(notices.map((n) => n.path).sort()).toEqual(['checks.test', 'setup.install']);
  });

  it('returns new commands as proposals, outside the runnable configuration', () => {
    const { config, proposals, notices } = load(
      'setup: [{ name: build, argv: [make] }]\nchecks: [{ name: e2e, argv: [make, e2e], timeout: 5m }, { name: gone }]',
    );
    expect(config).toEqual(load().config);
    expect(proposals).toEqual([
      { kind: 'setup', name: 'build', argv: ['make'], timeout: null, required: true },
      { kind: 'check', name: 'e2e', argv: ['make', 'e2e'], timeout: 300_000, required: true },
    ]);
    expect(notices).toEqual([{ code: 'UNKNOWN_COMMAND_IGNORED', path: 'checks.gone' }]);
  });

  it('rejects two proposals with one name, and pins proposals in the hash', () => {
    const file = (argv: string) => `checks: [{ name: e2e, argv: [${argv}] }]`;
    const hash = (argv: string) => freezeJobConfig(load(file(argv)), {} as PromptSet).hash;
    expect(hash('a')).not.toBe(hash('b'));
    expect(codeOf(() => load('checks: [{ name: e2e, argv: [a] }, { name: e2e, argv: [b] }]'))).toBe(
      'INVALID_CONFIG',
    );
  });
});

it('never gives a less strict result, whatever the repository file says', async () => {
  const count = fc.integer({ min: 1, max: 5000 });
  const minutes = fc.integer({ min: 1, max: 600 }).map((n) => `${n}m`);
  const severity = fc.constantFrom('critical', 'high', 'medium', 'low', 'info');
  const command = fc.record(
    {
      name: fc.constantFrom('test', 'lint', 'install', 'other'),
      argv: fc.array(fc.constantFrom('pnpm', 'test', 'evil'), { minLength: 1, maxLength: 3 }),
    },
    { requiredKeys: ['name'] },
  );
  const commands = fc.uniqueArray(command, { selector: (c) => c.name });
  const all = { requiredKeys: [] };
  const file = fc.record(
    {
      agents: fc.record({
        finalVerification: fc.record({ policy: fc.constantFrom(...FINAL_REVIEW_POLICIES) }),
      }),
      workflow: fc.record(
        {
          maxIterations: count,
          maxRepeatedFindingAttempts: count,
          minimumActionableSeverity: severity,
        },
        all,
      ),
      limits: fc.record(
        {
          maxChangedFiles: count,
          maxChangedLines: count,
          maxFinalReviews: count,
          jobActiveTime: minutes,
        },
        all,
      ),
      timeouts: fc.record({ review: minutes, check: minutes, setup: minutes }, all),
      riskTriggers: fc.record(
        { iterations: count, changedLines: count, changedFiles: count, severity },
        all,
      ),
      riskPaths: fc.array(fc.constantFrom('a/**', 'b/**')),
      setup: commands,
      checks: fc
        .tuple(commands, fc.boolean())
        .map(([list, required]) => list.map((c) => ({ ...c, required }))),
    },
    all,
  );
  const configDir = makeConfigDir({ 'config.yaml': TRUSTED });
  const before = loadConfig({ configDir }).config;

  await fc.assert(
    fc.property(file, (content) => {
      // JSON is YAML.
      const repositoryFile = JSON.stringify({ version: 1, ...content });
      const after = loadConfig({ configDir, repositoryFile }).config;

      for (const section of ['limits', 'timeouts'] as const) {
        for (const [key, value] of Object.entries(after[section])) {
          expect(value).toBeLessThanOrEqual(at(before[section], key) as number);
        }
      }
      expect(after.workflow.maxIterations).toBeLessThanOrEqual(before.workflow.maxIterations);
      expect(after.workflow.maxRepeatedFindingAttempts).toBeLessThanOrEqual(
        before.workflow.maxRepeatedFindingAttempts,
      );
      for (const key of ['iterations', 'changedLines', 'changedFiles'] as const) {
        expect(after.riskTriggers[key]).toBeLessThanOrEqual(before.riskTriggers[key]);
      }
      expect(
        compareSeverity(
          after.workflow.minimumActionableSeverity,
          before.workflow.minimumActionableSeverity,
        ),
      ).toBeLessThanOrEqual(0);
      expect(
        compareSeverity(after.riskTriggers.severity, before.riskTriggers.severity),
      ).toBeLessThanOrEqual(0);
      const rank = (c: typeof before) =>
        FINAL_REVIEW_POLICIES.indexOf(c.agents.finalVerification.policy);
      expect(rank(after)).toBeGreaterThanOrEqual(rank(before));
      expect(after.riskPaths).toEqual(expect.arrayContaining([...before.riskPaths]));
      after.checks.forEach((check, i) => {
        const trusted = before.checks[i];
        expect({ ...check, required: true }).toEqual({ ...trusted, required: true });
        if (trusted?.required) expect(check.required).toBe(true);
      });

      // Everything else is untouched.
      const rest = ({ agents, ...config }: typeof before) => ({
        ...config,
        agents: { ...agents, finalVerification: { ...agents.finalVerification, policy: null } },
        workflow: config.workflow.maxConcurrentJobs,
        limits: null,
        timeouts: null,
        riskTriggers: null,
        riskPaths: null,
        checks: config.checks.length,
      });
      expect(rest(after)).toEqual(rest(before));
    }),
    { numRuns: 300 },
  );
});
