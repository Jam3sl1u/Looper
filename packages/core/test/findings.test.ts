import { FindingStatus } from '@reviewloop/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SequentialIds } from '../../../tests/support/ids.js';
import { section } from '../../contracts/test/design-doc.js';
import {
  applyChecks,
  applyImplementation,
  applyInfeasible,
  applyPlan,
  applyReview,
  applyUserDecision,
  canMove,
  FINDING_TRANSITIONS,
  fingerprint,
  type FindingChanges,
  matchFindings,
  type MapPlace,
  type ReportedCandidate,
  similarity,
  track,
  type TrackedFinding,
} from '../src/index.js';
import {
  candidate,
  checkFinding,
  JOB_ID,
  record,
  reported,
  review,
  tracked,
} from './finding-samples.js';

const OPTIONS = {
  sameThreshold: 0.85,
  possibleDuplicateThreshold: 0.6,
  mapPlace: ((place) => place) as MapPlace,
};

describe('fingerprint', () => {
  const base = reported();
  it('ignores line numbers, word order and filler words', () => {
    expect(fingerprint({ ...base, title: 'Accepted: the expired SESSION' }, null)).toBe(
      fingerprint(base, 'other text'),
    );
  });
  it.each([
    { category: 'SECURITY' },
    { file: 'src/b.ts' },
    { symbol: 'x' },
    { title: 'Session lost' },
  ] as const)('changes with %j', (change) => {
    expect(fingerprint({ ...base, ...change }, null)).not.toBe(fingerprint(base, null));
  });
  it('uses the cited code without its spacing when there is no symbol', () => {
    const f = { ...base, symbol: null };
    expect(fingerprint(f, 'if (a) {\n  b()\n}')).toBe(fingerprint(f, 'if (a) { b() }'));
    expect(fingerprint(f, 'if (a) b()')).not.toBe(fingerprint(f, 'if (c) b()'));
  });
});

describe('similarity', () => {
  const a = candidate({ title: 'alpha beta', evidence: 'gamma' });
  it('adds up its four parts', () => {
    expect(similarity(a, a)).toBe(1);
    const other = { title: 'delta', evidence: 'epsilon' };
    expect(similarity(a, candidate(other))).toBe(0.75);
    expect(similarity(a, candidate({ ...other, category: 'OTHER' }))).toBe(0.6);
    expect(
      similarity(a, candidate({ ...other, category: 'OTHER', symbol: null, startLine: 97 })),
    ).toBe(0.35);
    expect(similarity(a, candidate({ ...other, category: 'OTHER', file: 'x', symbol: null }))).toBe(
      0,
    );
  });
  it('does not treat two findings without a file as being in the same place', () => {
    const nowhere = { file: null, symbol: null };
    expect(similarity(candidate(nowhere), candidate(nowhere))).toBe(0.4);
  });
});

describe('matchFindings', () => {
  const match = (
    reports: ReportedCandidate[],
    existing = [record()],
    mapPlace = OPTIONS.mapPlace,
  ) => matchFindings(reports, existing, { ...OPTIONS, mapPlace });

  it('follows the ID the reviewer gave, even when nothing else fits', () => {
    const old = record();
    const report = candidate({ file: 'b.ts', symbol: null, title: 'Other' }, old.id);
    expect(match([report], [record({ title: 'Other' }), old])).toEqual([
      { existingId: old.id, possibleDuplicates: [] },
    ]);
  });

  it('recognizes the same finding with other lines', () => {
    const old = record();
    expect(match([candidate({ startLine: 300, endLine: 310 })], [old])[0]?.existingId).toBe(old.id);
  });

  it('follows code that moved to a renamed file', () => {
    const old = record({ symbol: null });
    const moved = candidate({ file: 'src/session.ts', symbol: null, startLine: 10, endLine: 22 });
    expect(match([moved], [old])[0]?.existingId).toBeNull();
    const mapPlace: MapPlace = () => ({ file: 'src/session.ts', startLine: 10, endLine: 22 });
    expect(match([moved], [old], mapPlace)[0]?.existingId).toBe(old.id);
  });

  it('uses the thresholds inclusively', () => {
    const old = record({ title: 'one two', body: { ...record().body, evidence: 'three four' } });
    // Same place and category: 0.75. Two of five words shared: +0.1, which is exactly 0.85.
    const same = candidate({ title: 'one two', evidence: 'five' });
    expect(similarity(same, { ...old, evidence: 'three four' })).toBe(0.85);
    expect(match([same], [old])[0]?.existingId).toBe(old.id);
    // Only the place: exactly 0.6.
    const near = candidate({ title: 'six', evidence: 'seven', category: 'OTHER' });
    expect(match([near], [old])).toEqual([
      { existingId: null, possibleDuplicates: [{ id: old.id, score: 0.6 }] },
    ]);
  });

  it('never merges two reports into one finding', () => {
    const old = record();
    const result = match([candidate({ startLine: 1, endLine: 2 }), candidate()], [old]);
    expect(result).toEqual([
      { existingId: old.id, possibleDuplicates: [] },
      { existingId: null, possibleDuplicates: [{ id: old.id, score: 1 }] },
    ]);
  });

  it('gives a contested finding to the best fit', () => {
    const old = record();
    const weaker = candidate({ title: 'Expired session accepted silently' });
    const better = candidate({ title: 'Expired session accepted', category: 'SECURITY' }, old.id);
    expect(match([weaker, better], [old]).map((m) => m.existingId)).toEqual([null, old.id]);
  });

  it('answers for every report and uses each finding at most once', async () => {
    const word = fc.constantFrom('expired', 'token', 'session', 'lock', 'race');
    const shape = fc.record({
      file: fc.constantFrom('a.ts', 'b.ts', null),
      symbol: fc.constantFrom('f', 'g', null),
      title: fc.array(word, { minLength: 1, maxLength: 3 }).map((words) => words.join(' ')),
      startLine: fc.integer({ min: 1, max: 40 }),
    });
    await fc.assert(
      fc.property(
        fc.array(shape, { maxLength: 8 }),
        fc.array(shape, { maxLength: 8 }),
        (reports, old) => {
          const existing = old.map((o) => record({ ...o, endLine: o.startLine + 3 }));
          const result = match(
            reports.map((r) => candidate({ ...r, endLine: r.startLine + 3 })),
            existing,
          );
          expect(result).toHaveLength(reports.length);
          const used = result.flatMap((m) => m.existingId ?? []);
          expect(new Set(used).size).toBe(used.length);
        },
      ),
    );
  });
});

describe('the lifecycle', () => {
  it('is the one in the design document', () => {
    const rows = [
      ...section('## 9. Findings', '**Fingerprint:**').matchAll(
        /^\| `(\w+)` \| .+? \| (.+?) \|$/gm,
      ),
    ].map(([, status, next = '']) => [
      status,
      [...next.matchAll(/`(\w+)`/g)].map((m) => m[1]).sort(),
    ]);
    expect(Object.fromEntries(rows)).toEqual(
      Object.fromEntries(
        Object.entries(FINDING_TRANSITIONS).map(([from, to]) => [from, [...to].sort()]),
      ),
    );
  });
  it('allows notes in every status, and refuses the rest', () => {
    for (const status of FindingStatus.options) expect(canMove(status, status)).toBe(true);
    expect(canMove('VERIFIED', 'OPEN')).toBe(false);
    expect(() => applyUserDecision(tracked({ status: 'VERIFIED' }), 'reject', null)).toThrow(
      /VERIFIED to REJECTED/,
    );
  });
});

const steps = ({ changes }: FindingChanges) => changes.map((c) => `${c.from}>${c.to}`);

describe('applyReview', () => {
  const apply = (
    findings: TrackedFinding[],
    change: Parameters<typeof review>[0],
    existing: (string | null)[] = [],
  ) => {
    const report = review(change);
    return applyReview(report, {
      findings,
      candidates: report.findings.map((r, i) => candidate(r, existing[i] ?? null)),
      matches: report.findings.map((_, i) => ({
        existingId: existing[i] ?? null,
        possibleDuplicates: [],
      })),
      minimumSeverity: 'MEDIUM',
    });
  };
  const assess = (
    finding: TrackedFinding,
    assessment:
      'FIXED' | 'STILL_PRESENT' | 'DISPUTE_ACCEPTED' | 'DISPUTE_REJECTED' | 'NOT_ASSESSED',
  ) => apply([finding], { previousFindings: [{ findingId: 'F1', assessment, evidence: 'seen' }] });

  it('defers what is not worth fixing and opens the rest', () => {
    const low = reported({ severity: 'LOW', blocking: false });
    const { created } = apply([], {
      findings: [low, { ...low, blocking: true }, { ...low, severity: 'MEDIUM' }],
    });
    expect(created.map((f) => f.status)).toEqual(['DEFERRED', 'OPEN', 'OPEN']);
  });

  it('confirms or reopens a claimed fix', () => {
    const fixed = tracked({ status: 'RESOLVED' });
    expect(steps(assess(fixed, 'FIXED'))).toEqual(['RESOLVED>VERIFIED']);
    expect(steps(assess(fixed, 'STILL_PRESENT'))).toEqual(['RESOLVED>REOPENED']);
    expect(steps(assess(fixed, 'NOT_ASSESSED'))).toEqual([]);
  });

  it('accepts that another change fixed an open finding', () => {
    expect(steps(assess(tracked(), 'FIXED'))).toEqual(['OPEN>RESOLVED', 'RESOLVED>VERIFIED']);
  });

  it('closes a finding when the reviewer agrees with the planner', () => {
    const dispute = { disposition: 'FALSE_POSITIVE', rationale: 'checked by the caller' } as const;
    const { changes } = assess(tracked({}, { dispute }), 'DISPUTE_ACCEPTED');
    expect(changes).toMatchObject([{ to: 'REJECTED', ...dispute }]);
  });

  it('asks the user when a finding is maintained a second time', () => {
    const dispute = { disposition: 'INTENTIONAL', rationale: 'documented' } as const;
    const first = assess(tracked({}, { dispute }), 'DISPUTE_REJECTED');
    expect(first).toMatchObject({
      escalated: [],
      changes: [{ to: 'OPEN', patch: { disputeCount: 1 } }],
    });
    const finding = tracked({ disputeCount: 1 }, { dispute });
    for (const answer of ['DISPUTE_REJECTED', 'STILL_PRESENT'] as const) {
      const second = assess(finding, answer);
      expect(steps(second)).toEqual(['OPEN>NEEDS_INPUT']);
      expect(second.escalated).toEqual([finding]);
    }
  });

  it('reopens a closed finding only for new evidence', () => {
    const closed = tracked({ status: 'VERIFIED' });
    const again = (evidence: string) =>
      steps(apply([closed], { findings: [reported({ evidence })] }, [closed.record.id]));
    expect(again('expiresAt is  never read\nbefore issuing')).toEqual(['VERIFIED>VERIFIED']);
    expect(again('refresh() skips it too')).toEqual(['VERIFIED>REOPENED']);
  });

  it('never overturns a decision of the user', () => {
    const closed = tracked({ status: 'REJECTED' }, { userDecision: 'REJECTED' });
    const result = apply([closed], { findings: [reported({ evidence: 'new' })] }, [
      closed.record.id,
    ]);
    expect(steps(result)).toEqual(['REJECTED>REJECTED']);
    expect(result.created).toEqual([]);
  });

  it('can make a finding more serious, never less', () => {
    const update = (old: TrackedFinding, now: Parameters<typeof reported>[0]) =>
      apply([old], { findings: [reported(now)] }, [old.record.id]).changes[0]?.patch;
    expect(update(tracked(), { severity: 'LOW', blocking: false })).toMatchObject({
      severity: 'HIGH',
      blocking: true,
    });
    expect(
      update(tracked({ severity: 'LOW', blocking: false }), { severity: 'CRITICAL' }),
    ).toMatchObject({ severity: 'CRITICAL', blocking: true });
  });
});

describe('applyPlan', () => {
  const plan = (disposition: string, duplicateOf: string | null = null) =>
    ({
      schemaVersion: '1.0',
      dispositions: [{ findingId: 'F1', disposition, rationale: 'because', duplicateOf }],
      targets: [],
      questions: [],
    }) as unknown as Parameters<typeof applyPlan>[0];

  it('starts work on valid findings', () => {
    expect(steps(applyPlan(plan('VALID'), [tracked()], true))).toEqual([
      'OPEN>VALIDATED',
      'VALIDATED>IN_PROGRESS',
    ]);
    expect(steps(applyPlan(plan('VALID'), [tracked({ status: 'VALIDATED' })], true))).toEqual([
      'VALIDATED>IN_PROGRESS',
    ]);
  });

  it.each(['FALSE_POSITIVE', 'INTENTIONAL', 'NON_BLOCKING'])(
    'records %s as an objection without closing a blocking finding',
    (disposition) => {
      const finding = tracked();
      const { changes } = applyPlan(plan(disposition), [finding], true);
      expect(changes).toMatchObject([{ from: 'OPEN', to: 'OPEN', disposition }]);
    },
  );

  it('may defer what does not block', () => {
    expect(steps(applyPlan(plan('NON_BLOCKING'), [tracked({ blocking: false })], true))).toEqual([
      'OPEN>DEFERRED',
    ]);
  });

  it('links a duplicate', () => {
    const [first, second] = [tracked(), tracked({ number: 2 })];
    expect(applyPlan(plan('DUPLICATE', 'F2'), [first, second], true).duplicates).toEqual([
      { id: first.record.id, of: second.record.id },
    ]);
  });

  it('changes nothing but the finding in question while it waits for an answer', () => {
    expect(steps(applyPlan(plan('VALID'), [tracked()], false))).toEqual([]);
    expect(steps(applyPlan(plan('NEEDS_CLARIFICATION'), [tracked()], false))).toEqual([
      'OPEN>NEEDS_INPUT',
    ]);
  });
});

describe('after an implementation', () => {
  const report = {
    schemaVersion: '1.0' as const,
    outcome: 'DONE' as const,
    addressed: [{ findingId: 'F1', summary: 'added a check' }],
    changedFiles: [],
    testsAdded: [],
    deviations: [],
    remaining: [],
    questions: [],
  };
  const findings = [
    tracked({ status: 'IN_PROGRESS', attemptCount: 1 }),
    tracked({ status: 'IN_PROGRESS', number: 2 }),
    tracked({ number: 3 }),
  ];

  it('counts an attempt for every planned finding', () => {
    const { changes } = applyImplementation(report, findings, true);
    expect(changes.map((c) => [c.to, c.patch.attemptCount])).toEqual([
      ['RESOLVED', 2],
      ['VALIDATED', 1],
    ]);
  });
  it('believes no claim without a change', () => {
    expect(steps(applyImplementation(report, findings, false))).toEqual([
      'IN_PROGRESS>VALIDATED',
      'IN_PROGRESS>VALIDATED',
    ]);
  });
  it('returns findings of an infeasible plan without counting', () => {
    expect(applyInfeasible(findings).changes.map((c) => c.patch)).toEqual([{}, {}]);
  });
});

describe('applyChecks', () => {
  const failure = { checkName: 'test', failureSignature: 'test:1', summary: '1 failed' };
  it('opens, keeps, closes and reopens findings by failure', () => {
    const [created] = applyChecks([failure], []).created;
    if (!created) throw new Error('expected a finding');
    expect(created).toMatchObject({ blocking: true, category: 'VALIDATION', status: 'OPEN' });
    const known = (status: 'RESOLVED' | 'VERIFIED' | 'VALIDATED') => [
      checkFinding({ status, fingerprint: created.fingerprint }),
    ];
    expect(applyChecks([failure], known('VALIDATED'))).toMatchObject({ created: [], changes: [] });
    expect(steps(applyChecks([failure], known('RESOLVED')))).toEqual(['RESOLVED>REOPENED']);
    expect(steps(applyChecks([failure], known('VERIFIED')))).toEqual(['VERIFIED>REOPENED']);
    expect(steps(applyChecks([], known('VALIDATED')))).toEqual([
      'VALIDATED>RESOLVED',
      'RESOLVED>VERIFIED',
    ]);
    const other = applyChecks([{ ...failure, failureSignature: 'test:2' }], known('RESOLVED'));
    expect(steps(other)).toEqual(['RESOLVED>VERIFIED']);
    expect(other.created).toHaveLength(1);
  });
  it('leaves findings of reviewers alone', () => {
    expect(applyChecks([], [tracked({ status: 'RESOLVED' })]).changes).toEqual([]);
  });
});

describe('track', () => {
  const ids = new SequentialIds();
  const row = (change: object) => ({
    id: ids.next('findingHistory'),
    findingId: record().id,
    attemptId: null,
    actor: 'reviewer' as const,
    fromStatus: 'OPEN' as const,
    toStatus: 'OPEN' as const,
    disposition: null,
    rationale: null,
    evidence: null,
    checkpointId: null,
    createdAt: 1,
    ...change,
  });
  const objection = row({ actor: 'planner', disposition: 'FALSE_POSITIVE', rationale: 'no' });

  it('knows an objection until a reviewer answers it', () => {
    const finding = record();
    expect(finding.jobId).toBe(JOB_ID);
    expect(track(finding, [objection]).dispute).toEqual({
      disposition: 'FALSE_POSITIVE',
      rationale: 'no',
    });
    expect(track(finding, [objection, row({})]).dispute).toBeNull();
  });
  it('remembers what the user decided', () => {
    const decided = row({ actor: 'user', toStatus: 'REJECTED' });
    expect(
      track(record(), [decided, row({ fromStatus: 'REJECTED', toStatus: 'REJECTED' })]),
    ).toMatchObject({
      userDecision: 'REJECTED',
      ref: 'F1',
    });
  });
});
