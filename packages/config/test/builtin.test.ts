import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseFile } from '../src/parse.js';
import { DefaultsFile, ProfileFile } from '../src/schema.js';

const dir = new URL('../../../config/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, dir), 'utf8');

it('has complete defaults with the documented limits', () => {
  expect(parseFile(DefaultsFile, read('defaults.yaml'), 'defaults.yaml')).toMatchObject({
    profile: 'standard',
    providers: { codex: { billingMode: 'subscription' }, claude: { billingMode: 'subscription' } },
    workflow: {
      maxIterations: 5,
      maxRepeatedFindingAttempts: 2,
      maxConcurrentJobs: 1,
      minimumActionableSeverity: 'MEDIUM',
    },
    limits: {
      maxChangedFiles: 40,
      maxChangedLines: 1500,
      maxFinalReviews: 2,
      jobActiveTime: 4 * 3_600_000,
    },
    findings: { sameThreshold: 0.85, possibleDuplicateThreshold: 0.6 },
    validation: { allowWaivingNewFailures: false },
    setup: [],
    checks: [],
  });
});

const sol = 'gpt-6.2-sol';
const terra = 'gpt-6.1-terra';
const opus = 'claude-opus-5-5';
const sonnet = 'claude-sonnet-5-5';

// The profile table in section 14 of the technical design.
it.each([
  [
    'standard',
    [sol, 'medium'],
    [opus, 'medium'],
    [sonnet, 'medium'],
    [terra, 'medium'],
    [sol, 'medium', 'risk-based'],
    undefined,
  ],
  [
    'quick',
    [sol, 'medium'],
    [sonnet, 'medium'],
    [sonnet, 'medium'],
    [terra, 'medium'],
    [sol, 'medium', 'off'],
    2,
  ],
  [
    'deep',
    [sol, 'high'],
    [opus, 'high'],
    [sonnet, 'high'],
    [sol, 'medium'],
    [sol, 'high', 'always'],
    undefined,
  ],
])('defines the %s profile', (name, initial, plan, implement, followUp, final, iterations) => {
  const { agents, workflow } = parseFile(ProfileFile, read(`profiles/${name}.yaml`), name);
  const of = (agent: { model: string; effort: string }) => [agent.model, agent.effort];
  expect(of(agents.initialReview)).toEqual(initial);
  expect(of(agents.planning)).toEqual(plan);
  expect(of(agents.implementation)).toEqual(implement);
  expect(of(agents.followUp)).toEqual(followUp);
  expect([...of(agents.finalVerification), agents.finalVerification.policy]).toEqual(final);
  expect(workflow?.maxIterations).toBe(iterations);
  for (const agent of Object.values(agents)) {
    expect(agent.provider).toBe(agent.model.startsWith('claude-') ? 'claude' : 'codex');
  }
});

it('ships only the three documented profiles', () => {
  expect(readdirSync(new URL('profiles/', dir)).sort()).toEqual([
    'deep.yaml',
    'quick.yaml',
    'standard.yaml',
  ]);
});
