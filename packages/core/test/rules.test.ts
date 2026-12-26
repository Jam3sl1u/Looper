import type { AgentQuestion, ReviewResult } from '@reviewloop/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { plan as samplePlan, question } from '../../contracts/test/samples.js';
import {
  assessReview,
  implementationProblems,
  isCoarse,
  isPreExisting,
  isRepositoryPath,
  newFailures,
  planProblems,
  type ReviewContext,
  type TrackedFinding,
} from '../src/index.js';
import { testSignature } from '../src/index.js';
import { checkFinding, reported, review, tracked, TREE } from './finding-samples.js';

const FILE = 'src/auth/session.ts';
const context = (change: Partial<ReviewContext> = {}): ReviewContext => ({
  tree: TREE,
  findings: [],
  changedSinceLastReview: true,
  files: new Map([[FILE, 'line\n'.repeat(120)]]),
  deletedFiles: new Set(['gone.ts']),
  answeredTopics: new Set(),
  minimumSeverity: 'MEDIUM',
  thresholds: { sameThreshold: 0.85, possibleDuplicateThreshold: 0.6 },
  mapPlace: (place) => place,
  ...change,
});
const assess = (report: Partial<ReviewResult>, change: Partial<ReviewContext> = {}) =>
  assessReview(review(report), context(change));
const previous = (
  assessment: ReviewResult['previousFindings'][number]['assessment'],
  findingId = 'F1',
) => ({ previousFindings: [{ findingId, assessment, evidence: 'seen' }] });
const ready = { verdict: 'READY_TO_MERGE' } as const;
const asked = (change: Partial<AgentQuestion> = {}) => ({ ...question(), ...change });

describe('a review', () => {
  it('is accepted when it is consistent', () => {
    expect(assess(ready)).toMatchObject({ ok: true, verdict: 'READY_TO_MERGE' });
    expect(assess({ findings: [reported()] })).toMatchObject({
      ok: true,
      verdict: 'CHANGES_REQUIRED',
      changes: { created: [{ status: 'OPEN' }] },
    });
  });

  it('may report on a deleted file, and without any file', () => {
    const nowhere = { symbol: null, startLine: null, endLine: null };
    expect(
      assess({
        findings: [reported({ ...nowhere, file: 'gone.ts' }), reported({ ...nowhere, file: null })],
      }).ok,
    ).toBe(true);
  });

  const open = [tracked()];
  const disputed = [tracked({}, { dispute: { disposition: 'FALSE_POSITIVE', rationale: 'no' } })];
  it.each<[string, Partial<ReviewResult>, Partial<ReviewContext>, RegExp]>([
    ['wrong content', { ...ready, reviewedContentHash: 'x' }, {}, /reviewedContentHash must be/],
    ['nothing to change', {}, {}, /needs a finding that is open/],
    [
      'only a cosmetic finding',
      { findings: [reported({ severity: 'LOW', blocking: false })] },
      {},
      /needs a finding that is open/,
    ],
    ['no question', { verdict: 'NEEDS_INPUT' }, {}, /at least one blocking question/],
    [
      'a question that does not block',
      { verdict: 'NEEDS_INPUT', questions: [asked({ blocking: false })] },
      {},
      /at least one blocking question/,
    ],
    ['an omitted finding', ready, { findings: open }, /F1 is missing/],
    ['an unknown finding', { ...ready, ...previous('FIXED', 'F9') }, {}, /"F9" is not one/],
    [
      'a finding listed twice',
      {
        ...ready,
        previousFindings: [
          ...previous('FIXED').previousFindings,
          ...previous('STILL_PRESENT').previousFindings,
        ],
      },
      { findings: open },
      /F1 is listed twice/,
    ],
    [
      'a fix without a change',
      { ...ready, ...previous('FIXED') },
      { findings: open, changedSinceLastReview: false },
      /nothing has changed/,
    ],
    [
      'an answer to no objection',
      { ...ready, ...previous('DISPUTE_ACCEPTED') },
      { findings: open },
      /nobody disputes it/,
    ],
    [
      'ready without looking',
      { ...ready, ...previous('NOT_ASSESSED') },
      { findings: open },
      /must be assessed/,
    ],
    [
      'a verdict on a closed finding',
      { ...ready, ...previous('FIXED') },
      { findings: [tracked({ status: 'VERIFIED' })] },
      /is closed/,
    ],
    [
      'a verdict on a failed check',
      { ...ready, ...previous('FIXED') },
      { findings: [checkFinding()] },
      /engine judges itself/,
    ],
    [
      'fixed and reported again',
      { ...previous('FIXED'), findings: [reported({ startLine: 5, endLine: 6 })] },
      { findings: open },
      /is F1, which you also assessed as FIXED/,
    ],
    [
      'dispute accepted and reported again',
      { ...previous('DISPUTE_ACCEPTED'), findings: [reported({ existingFindingId: 'F1' })] },
      { findings: disputed },
      /assessed as DISPUTE_ACCEPTED/,
    ],
    [
      'an unknown existing finding',
      { findings: [reported({ existingFindingId: 'F7' })] },
      {},
      /existingFindingId must be/,
    ],
    [
      'a failed check as existing finding',
      { findings: [reported({ existingFindingId: 'F1' })] },
      { findings: [checkFinding()] },
      /existingFindingId must be/,
    ],
    ['a missing file', { findings: [reported({ file: 'b.ts' })] }, {}, /does not exist/],
    ['a path outside', { findings: [reported({ file: '../b.ts' })] }, {}, /not a path relative/],
    ['reversed lines', { findings: [reported({ endLine: 3 })] }, {}, /are not in the file/],
    [
      'lines past the end',
      { findings: [reported({ startLine: 500, endLine: 501 })] },
      {},
      /are not in the file/,
    ],
    ['lines without a file', { findings: [reported({ file: null })] }, {}, /lines need a file/],
    [
      'an end without a start',
      { findings: [reported({ startLine: null })] },
      {},
      /endLine needs startLine/,
    ],
  ])('goes back for %s', (_, report, change, message) => {
    const result = assess(report, change);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems.join('\n')).toMatch(message);
  });

  it('waits for the user on a blocking question, without having to be complete', () => {
    const report: Partial<ReviewResult> = { verdict: 'NEEDS_INPUT', questions: [asked()] };
    const expected = { ok: true, verdict: 'NEEDS_INPUT', changes: null };
    expect(assess(report, { findings: open })).toEqual(expected);
    // Also when the reviewer claims a verdict at the same time.
    expect(assess({ ...report, ...ready })).toEqual(expected);
    expect(assess({ verdict: 'BLOCKED' })).toMatchObject({ verdict: 'BLOCKED', changes: null });
  });

  it('is not ready while a blocking finding or failed check remains', () => {
    const remaining: [TrackedFinding, Partial<ReviewResult>][] = [
      [tracked({ status: 'RESOLVED' }), previous('STILL_PRESENT')],
      [checkFinding(), {}],
    ];
    for (const [finding, report] of remaining) {
      expect(assess({ ...ready, ...report }, { findings: [finding] })).toMatchObject({
        ok: true,
        verdict: 'CHANGES_REQUIRED',
      });
    }
    expect(assess({ ...ready, findings: [reported()] })).toMatchObject({
      verdict: 'CHANGES_REQUIRED',
    });
  });

  it('can be ready with findings that do not block', () => {
    expect(assess({ ...ready, findings: [reported({ blocking: false })] })).toMatchObject({
      verdict: 'READY_TO_MERGE',
    });
  });

  it('becomes a question when planner and reviewer stay apart', () => {
    const [first] = disputed;
    if (!first) throw new Error('expected a finding');
    const finding = { ...first, record: { ...first.record, disputeCount: 1 } };
    expect(assess(previous('DISPUTE_REJECTED'), { findings: [finding] })).toMatchObject({
      verdict: 'NEEDS_INPUT',
      changes: { escalated: [finding] },
    });
  });
});

describe('questions', () => {
  it.each<[string, AgentQuestion[], RegExp]>([
    ['the same topic twice', [asked(), asked()], /used twice/],
    ['an answered topic', [asked({ topicKey: 'known' })], /already answered/],
    ['a reserved topic', [asked({ topicKey: 'engine-x' })], /reserved/],
    ['an unknown finding', [asked({ findingId: 'F4' })], /no finding "F4"/],
    ['a wrong recommendation', [asked({ recommendedChoiceId: 'x' })], /not one of the choices/],
    ['a bad path', [asked({ paths: ['/etc/passwd'] })], /not a path relative/],
    [
      'equal choices',
      [asked({ choices: question().choices.map((c) => ({ ...c, id: 'reject' })) })],
      /same id/,
    ],
  ])('go back for %s', (_, questions, message) => {
    const result = assess({ ...ready, questions }, { answeredTopics: new Set(['known']) });
    expect(!result.ok && result.problems.join('\n')).toMatch(message);
  });
});

describe('a plan', () => {
  const both = [tracked(), tracked({ number: 2 })];
  const [target] = samplePlan().targets;
  if (!target) throw new Error('expected a target');
  const plan = (
    dispositions: [ref: string, disposition: string, duplicateOf?: string][],
    targets: string[][],
    more: Partial<ReturnType<typeof samplePlan>> = {},
  ) => ({
    ...samplePlan(),
    questions: [],
    dispositions: dispositions.map(([findingId, disposition, duplicateOf = null]) => ({
      findingId,
      disposition: disposition as 'VALID',
      rationale: 'x',
      duplicateOf,
    })),
    targets: targets.map((findingIds) => ({ ...target, findingIds })),
    ...more,
  });
  const problems = (p: ReturnType<typeof plan>, given: TrackedFinding[] = both) =>
    planProblems(p, { findings: given, given, answeredTopics: new Set() }).join('\n');

  it('is accepted when every finding is decided and every valid one is planned', () => {
    expect(
      problems(
        plan(
          [
            ['F1', 'VALID'],
            ['F2', 'DUPLICATE', 'F1'],
          ],
          [['F1']],
        ),
      ),
    ).toBe('');
    expect(
      problems(
        plan(
          [
            ['F1', 'INTENTIONAL'],
            ['F2', 'FALSE_POSITIVE'],
          ],
          [],
        ),
      ),
    ).toBe('');
  });

  it.each<[string, ReturnType<typeof plan>, RegExp]>([
    ['an omission', plan([['F1', 'VALID']], [['F1']]), /F2 is missing/],
    ['an unknown finding', plan([['F3', 'VALID']], [['F3']]), /"F3": this is not one/],
    [
      'two answers',
      plan(
        [
          ['F1', 'VALID'],
          ['F1', 'VALID'],
          ['F2', 'INTENTIONAL'],
        ],
        [['F1']],
      ),
      /F1 is listed twice/,
    ],
    [
      'a valid finding without a target',
      plan(
        [
          ['F1', 'VALID'],
          ['F2', 'INTENTIONAL'],
        ],
        [],
      ),
      /needs a target/,
    ],
    [
      'work on a rejected finding',
      plan(
        [
          ['F1', 'VALID'],
          ['F2', 'INTENTIONAL'],
        ],
        [['F1', 'F2']],
      ),
      /"F2" has no disposition VALID/,
    ],
    [
      'a clarification without a question',
      plan(
        [
          ['F1', 'NEEDS_CLARIFICATION'],
          ['F2', 'INTENTIONAL'],
        ],
        [],
      ),
      /needs a blocking question/,
    ],
    [
      'a duplicate of itself',
      plan(
        [
          ['F1', 'DUPLICATE', 'F1'],
          ['F2', 'INTENTIONAL'],
        ],
        [],
      ),
      /must name another/,
    ],
    [
      'a circle of duplicates',
      plan(
        [
          ['F1', 'DUPLICATE', 'F2'],
          ['F2', 'DUPLICATE', 'F1'],
        ],
        [],
      ),
      /must not be a duplicate itself/,
    ],
    [
      'a path outside',
      {
        ...plan(
          [
            ['F1', 'VALID'],
            ['F2', 'INTENTIONAL'],
          ],
          [],
        ),
        targets: [{ ...target, changes: [{ path: '../x', intent: '' }] }],
      },
      /not a path relative/,
    ],
  ])('goes back for %s', (_, p, message) => {
    expect(problems(p)).toMatch(message);
  });

  it('cannot argue with a failed check or with the user', () => {
    const objection = plan([['F1', 'FALSE_POSITIVE']], []);
    expect(problems(objection, [checkFinding()])).toMatch(/failed check must be/);
    expect(problems(objection, [tracked({}, { userDecision: 'VALIDATED' })])).toMatch(
      /user decided/,
    );
  });

  it('may ask first and plan later', () => {
    const p = plan(
      [
        ['F1', 'NEEDS_CLARIFICATION'],
        ['F2', 'VALID'],
      ],
      [],
      {
        questions: [asked({ findingId: 'F1' })],
      },
    );
    expect(problems(p)).toBe('');
  });
});

it('an implementation report may name only planned findings', () => {
  const report = {
    schemaVersion: '1.0' as const,
    outcome: 'DONE' as const,
    addressed: [{ findingId: 'F2', summary: '' }],
    changedFiles: ['.git/config'],
    testsAdded: [],
    deviations: [],
    remaining: [],
    questions: [],
  };
  const findings = [tracked({ status: 'IN_PROGRESS' }), tracked({ number: 2 })];
  const problems = implementationProblems(report, { findings, answeredTopics: new Set() });
  expect(problems).toHaveLength(2);
  expect(problems.join('\n')).toMatch(/"F2" is not in the plan[\s\S]*\.git\/config/);
});

describe('check results', () => {
  const check = (change: object = {}) => ({
    checkName: 'test',
    required: true,
    outcome: 'FAILED' as const,
    exitCode: 1,
    failureSignature: null,
    ...change,
  });
  it('separate new failures from old ones', () => {
    expect(newFailures([check()], [])).toHaveLength(1);
    expect(newFailures([check()], [check()])).toEqual([]);
    expect(newFailures([check()], [check({ outcome: 'PASSED', exitCode: 0 })])).toHaveLength(1);
    expect(
      newFailures([check({ failureSignature: 'b' })], [check({ failureSignature: 'a' })]),
    ).toHaveLength(1);
    expect(newFailures([check({ outcome: 'TIMED_OUT', exitCode: null })], [check()])).toHaveLength(
      1,
    );
  });
  it('ignore optional checks, and never call a passed check an old failure', () => {
    expect(newFailures([check({ required: false })], [])).toEqual([]);
    expect(isPreExisting(check({ outcome: 'PASSED' }), [check()])).toBe(false);
  });
  it('know a failure again when some of the tests were fixed, but not when one was added', async () => {
    const names = fc.uniqueArray(fc.constantFrom('a', 'b "x"', 'c]', 'd\ne'), { minLength: 1 });
    const failing = (tests: string[], exitCode = 1) =>
      check({ exitCode, failureSignature: testSignature(exitCode, tests) });
    await fc.assert(
      fc.property(names, names, (before, now) => {
        const isKnown = isPreExisting(failing(now), [failing(before)]);
        expect(isKnown).toBe(now.every((name) => before.includes(name)));
        // A crash is something else than a failing test.
        expect(isPreExisting(failing(now, 139), [failing(before)])).toBe(false);
        expect(isPreExisting(failing(now), [check()])).toBe(false);
      }),
    );
  });
  it('say whether the comparison is coarse, and name only a few tests', () => {
    const failing = check({ failureSignature: testSignature(1, 'g f e d c b a'.split(' ')) });
    expect([check(), failing, check({ outcome: 'PASSED' })].map(isCoarse)).toEqual([
      true,
      false,
      false,
    ]);
    expect(newFailures([failing], [])[0]?.summary).toBe(
      '"test" failed with exit code 1: a; b; c; d; e; and 2 more',
    );
  });
});

it.each([
  '/a',
  '../a',
  'a/../b',
  './a',
  'a//b',
  '',
  'a\\b',
  'a\0',
  '.git/config',
  '.GIT/x',
  'C:/x',
])('refuses the path %j', (path) => {
  expect(isRepositoryPath(path)).toBe(false);
});
it.each(['a', '.github/workflows/x.yml', 'src/ü b.ts', '.gitignore', 'a..b/c'])(
  'accepts the path %j',
  (path) => {
    expect(isRepositoryPath(path)).toBe(true);
  },
);
