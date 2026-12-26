import type { FindingStatus } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import {
  type CheckSummary,
  evaluateGate,
  finalReviewReasons,
  type GateInput,
  type GateRule,
  type RiskFacts,
  type RiskPolicy,
  stopBeforeFinalReview,
  stopBeforeIteration,
} from '../src/index.js';
import { tracked, TREE } from './finding-samples.js';

const HASH = 'c'.repeat(64);
const here = { tree: TREE, configHash: HASH };
const elsewhere = [
  { ...here, tree: 'd'.repeat(40) },
  { ...here, configHash: 'e'.repeat(64) },
];
const check = (change: Partial<CheckSummary> = {}): CheckSummary => ({
  checkName: 'test',
  required: true,
  outcome: 'PASSED',
  exitCode: 0,
  failureSignature: null,
  ...change,
});
const failing = check({ outcome: 'FAILED', exitCode: 1, failureSignature: 'test:a' });

const good = (change: Partial<GateInput> = {}): GateInput => ({
  ...here,
  worktree: { tree: TREE, clean: true },
  refsMoved: false,
  openBlockingQuestions: 0,
  review: { ...here, ready: true },
  findings: [],
  requiredChecks: ['test'],
  noChecksAccepted: false,
  checks: { ...here, results: [check()] },
  baseline: [],
  waivers: [],
  allowWaivingNewFailures: false,
  finalReviewRequired: true,
  finalReview: { ...here, ready: true },
  ...change,
});

/** In order of urgency: how each rule breaks, and what it leads to. */
const broken: readonly (readonly [GateRule, Partial<GateInput>, string])[] = [
  ['G1', { worktree: { tree: TREE, clean: false } }, 'AMBIGUOUS_STATE'],
  ['G8', { refsMoved: true }, 'STALE'],
  ['G4', { openBlockingQuestions: 1 }, 'WAIT_FOR_ANSWERS'],
  ['G2', { review: null }, 'AMBIGUOUS_STATE'],
  ['G3', { findings: [tracked()] }, 'AMBIGUOUS_STATE'],
  ['G6', { requiredChecks: [] }, 'CHECKS_NOT_CONFIGURED'],
  ['G5', { checks: { ...here, results: [failing] } }, 'WAIVER'],
  ['G7', { finalReview: null }, 'FINAL_REVIEW'],
];
const stepOf = (input: GateInput): string => {
  const { next } = evaluateGate(input);
  return next.kind === 'BLOCK' ? next.reason : next.kind;
};

describe('evaluateGate', () => {
  it('passes for exactly this content when every rule holds', () => {
    const { failed, next } = evaluateGate(good());
    expect(failed).toEqual([]);
    expect(next).toEqual({ kind: 'PASS', pass: here });
  });

  it.each(broken)('%s alone fails', (rule, change, step) => {
    expect(evaluateGate(good(change)).failed).toEqual([rule]);
    expect(stepOf(good(change))).toBe(step);
  });

  it('reports every failed rule and acts on the most urgent one', () => {
    broken.forEach(([a, first], i) => {
      for (const [b, second] of broken.slice(i + 1)) {
        // G5 and G6 look at the same setting, so they cannot fail together this way.
        if (a === 'G6' && b === 'G5') continue;
        const both = good({ ...first, ...second });
        expect(evaluateGate(both).failed).toEqual([a, b]);
        expect(evaluateGate(both).next.kind).not.toBe('PASS');
        if (a === 'G1' || a === 'G8' || a === 'G4') expect(stepOf(both)).toBe(stepOf(good(first)));
      }
    });
  });

  it('never uses a result for other content or another configuration', () => {
    for (const other of elsewhere) {
      const results: Partial<GateInput>[] = [
        { review: { ...other, ready: true } },
        { checks: { ...other, results: [check()] } },
        { finalReview: { ...other, ready: true } },
      ];
      for (const change of results) expect(evaluateGate(good(change)).next.kind).not.toBe('PASS');
    }
    expect(stepOf(good({ worktree: { tree: 'd'.repeat(40), clean: true } }))).toBe(
      'AMBIGUOUS_STATE',
    );
  });

  it('reviews again when a finding or a missing review leaves a doubt', () => {
    const undecided = { finalReview: null, finalReviewRequired: false };
    expect(stepOf(good({ ...undecided, review: null }))).toBe('FINAL_REVIEW');
    expect(stepOf(good({ ...undecided, findings: [tracked()] }))).toBe('FINAL_REVIEW');
  });

  it('ignores findings that are closed or do not block', () => {
    const closed: FindingStatus[] = ['VERIFIED', 'REJECTED', 'DEFERRED'];
    const findings = [
      ...closed.map((status) => tracked({ status })),
      tracked({ blocking: false, status: 'OPEN' }),
    ];
    expect(stepOf(good({ findings }))).toBe('PASS');
    expect(stepOf(good({ findings: [tracked({ status: 'RESOLVED' })] }))).not.toBe('PASS');
  });

  it.each(['FAILED', 'TIMED_OUT', 'ERROR'] as const)('needs a waiver for %s', (outcome) => {
    expect(stepOf(good({ checks: { ...here, results: [check({ outcome })] } }))).toBe('WAIVER');
  });

  it('does not count a check that has no result or was skipped', () => {
    for (const results of [[], [check({ outcome: 'SKIPPED' })]]) {
      expect(stepOf(good({ checks: { ...here, results } }))).toBe('CHECK_INFRASTRUCTURE');
    }
  });

  it('accepts a waiver only for the same failure, and only if it is old', () => {
    const waivers = [{ checkName: 'test', failureSignature: 'test:a' }];
    const input = { checks: { ...here, results: [failing] }, waivers };
    expect(stepOf(good(input))).toBe('WAIVER');
    expect(stepOf(good({ ...input, baseline: [failing] }))).toBe('PASS');
    expect(stepOf(good({ ...input, allowWaivingNewFailures: true }))).toBe('PASS');
    const other = check({ outcome: 'FAILED', failureSignature: 'test:b' });
    expect(
      stepOf(good({ ...input, checks: { ...here, results: [other] }, baseline: [other] })),
    ).toBe('WAIVER');
  });

  it('ignores checks that are not required, and an accepted lack of checks', () => {
    const lint = check({ checkName: 'lint', required: false, outcome: 'FAILED' });
    expect(stepOf(good({ checks: { ...here, results: [check(), lint] } }))).toBe('PASS');
    expect(stepOf(good({ requiredChecks: [], noChecksAccepted: true, checks: null }))).toBe('PASS');
  });
});

describe('finalReviewReasons', () => {
  const policy: RiskPolicy = {
    policy: 'risk-based',
    triggers: { iterations: 2, changedLines: 400, changedFiles: 2, severity: 'HIGH' },
    riskPaths: ['**/auth/**', '.github/workflows/**'],
  };
  const calm: RiskFacts = {
    iteration: 1,
    changedPaths: ['src/a.ts', 'src/b.ts'],
    changedLines: 400,
    severities: ['MEDIUM'],
  };

  it('asks for none below every trigger', () => {
    expect(finalReviewReasons(policy, calm)).toEqual([]);
  });

  it.each<[string, Partial<RiskFacts>]>([
    ['iterations', { iteration: 2 }],
    ['lines', { changedLines: 401 }],
    ['files', { changedPaths: ['a', 'b', 'c'] }],
    ['severity', { severities: ['LOW', 'CRITICAL'] }],
    ['a risk path', { changedPaths: ['src/auth/session.ts'] }],
    ['a hidden risk path', { changedPaths: ['.github/workflows/ci.yml'] }],
  ])('asks for one because of %s', (_, change) => {
    expect(finalReviewReasons(policy, { ...calm, ...change })).toHaveLength(1);
  });

  it('follows the policies "off" and "always"', () => {
    const risky = { ...calm, iteration: 9 };
    expect(finalReviewReasons({ ...policy, policy: 'off' }, risky)).toEqual([]);
    expect(finalReviewReasons({ ...policy, policy: 'always' }, calm)).toHaveLength(1);
  });
});

describe('stop rules', () => {
  const limits = { maxIterations: 3, maxRepeatedFindingAttempts: 2, maxFinalReviews: 2 };

  it('stops when no iteration is left', () => {
    expect(stopBeforeIteration({ iteration: 2, limits }, [])).toBeNull();
    expect(stopBeforeIteration({ iteration: 3, limits }, [])?.reason).toBe('MAX_ITERATIONS');
  });

  it('stops for a blocking finding that survived its attempts', () => {
    const stop = (change: Parameters<typeof tracked>[0]) =>
      stopBeforeIteration({ iteration: 1, limits }, [tracked(change)])?.reason;
    expect(stop({ attemptCount: 1 })).toBeUndefined();
    expect(stop({ attemptCount: 2 })).toBe('REPEATED_FINDING');
    expect(stop({ attemptCount: 2, status: 'VERIFIED' })).toBeUndefined();
    expect(stop({ attemptCount: 2, blocking: false })).toBeUndefined();
  });

  it('limits final reviews', () => {
    expect(stopBeforeFinalReview({ finalReviewCount: 1, limits })).toBeNull();
    expect(stopBeforeFinalReview({ finalReviewCount: 2, limits })?.reason).toBe(
      'FINAL_REVIEW_LIMIT',
    );
  });

  it('treats a missing limit as zero', () => {
    expect(stopBeforeIteration({ iteration: 0, limits: {} }, [])).not.toBeNull();
    expect(stopBeforeFinalReview({ finalReviewCount: 0, limits: {} })).not.toBeNull();
  });
});
