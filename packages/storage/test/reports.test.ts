import type { FindingHistoryRecord, NewFindingRecord } from '@reviewloop/core/ports';
import { describe, expect, it } from 'vitest';
import { implementation, plan, question, review } from '../../contracts/test/samples.js';
import { codeOf } from './helpers.js';
import { CONFIG_HASH, setup, TREE } from './job.js';

const SHA = 'f'.repeat(64);

function start() {
  const base = setup();
  const { storage, next, job } = base;
  /** A finished attempt, so that the next one may start. */
  const attempt = (jobId = job.id) => {
    const { id } = storage.attempts.insert({
      id: next('attempt'),
      jobId,
      stage: 'INITIAL_REVIEW',
      configHash: CONFIG_HASH,
      createdAt: 20,
    });
    storage.attempts.finish(id, { status: 'SUCCEEDED' }, 21);
    return id;
  };
  const finding = (change: Partial<NewFindingRecord> = {}): NewFindingRecord => ({
    id: next('finding'),
    jobId: job.id,
    status: 'OPEN',
    severity: 'HIGH',
    category: 'CORRECTNESS',
    blocking: true,
    file: 'a.ts',
    symbol: null,
    startLine: 1,
    endLine: null,
    title: 'T',
    body: {
      origin: 'review',
      checkName: null,
      reporterId: 'R1',
      description: 'd',
      evidence: 'e',
      recommendation: '',
      confidence: 0.5,
    },
    fingerprint: SHA,
    firstReviewId: null,
    createdAt: 30,
    updatedAt: 30,
    ...change,
  });
  return { ...base, attempt, finding };
}

describe('prompt versions', () => {
  it('keep one version per name and content', () => {
    const { storage, next } = setup();
    const version = (name: string) => ({
      id: next('promptVersion'),
      name,
      source: '/x.md',
      contentSha256: SHA,
      content: 'Review {{iteration}}',
      createdAt: 1,
    });
    const first = storage.promptVersions.put(version('planning'));
    expect(storage.promptVersions.put({ ...version('planning'), createdAt: 9 })).toEqual(first);
    expect(storage.promptVersions.put(version('followUp')).id).not.toBe(first.id);
    expect(storage.promptVersions.get(first.id)).toEqual(first);
    expect(storage.promptVersions.find('planning', SHA)).toEqual(first);
    expect(storage.promptVersions.find('planning', 'e'.repeat(64))).toBeUndefined();
    expect(codeOf(() => storage.promptVersions.put({ ...version('planning'), content: 'x' }))).toBe(
      'ROW_INVALID',
    );
  });
});

describe('findings', () => {
  it('are numbered within their job and keep their data', () => {
    const { storage, finding, newJob, other } = start();
    const second = storage.jobs.insert(newJob());
    const input = finding();
    const a = storage.findings.insert(input);
    expect(a).toEqual({ ...input, number: 1, attemptCount: 0, disputeCount: 0 });
    expect(storage.findings.insert(finding()).number).toBe(2);
    expect(storage.findings.insert(finding({ jobId: second.id })).number).toBe(1);
    expect(
      other()
        .findings.listByJob(a.jobId)
        .map((f) => f.number),
    ).toEqual([1, 2]);
  });

  it('change only the given fields', () => {
    const { storage, finding } = start();
    const a = storage.findings.insert(finding());
    const body = { ...a.body, evidence: 'new' };
    const patch = {
      status: 'RESOLVED',
      blocking: false,
      attemptCount: 1,
      startLine: null,
      body,
    } as const;
    expect(storage.findings.update(a.id, patch, 40)).toEqual({ ...a, ...patch, updatedAt: 40 });
    expect(codeOf(() => storage.findings.update('fnd_x', {}, 1))).toBe('NOT_FOUND');
  });

  it('keep their history in order, and links', () => {
    const { storage, finding, next } = start();
    const [a, b] = [storage.findings.insert(finding()), storage.findings.insert(finding())];
    const entry = (evidence: string | null): FindingHistoryRecord => ({
      id: next('findingHistory'),
      findingId: a.id,
      attemptId: null,
      actor: 'reviewer',
      fromStatus: null,
      toStatus: 'OPEN',
      disposition: null,
      rationale: null,
      evidence,
      checkpointId: null,
      createdAt: 30,
    });
    const history = [entry('"quoted" text'), entry(null)];
    history.forEach((h) => {
      storage.findings.addHistory(h);
    });
    expect(storage.findings.historyByJob(a.jobId)).toEqual(history);

    const link = {
      findingId: b.id,
      otherId: a.id,
      relation: 'POSSIBLE_DUPLICATE',
      score: 0.7,
    } as const;
    storage.findings.link(link);
    storage.findings.link({ ...link, relation: 'DUPLICATE', score: null });
    expect(storage.findings.linksByJob(a.jobId)).toEqual([
      { ...link, relation: 'DUPLICATE', score: null },
    ]);
  });
});

describe('reports', () => {
  const insertReview = (
    { storage, next, job, attempt }: ReturnType<typeof start>,
    effectiveVerdict: 'READY_TO_MERGE' | 'CHANGES_REQUIRED' | 'NEEDS_INPUT',
    kind: 'FINAL' | 'INITIAL' = 'FINAL',
    tree = TREE,
  ) => {
    const record = {
      id: next('review'),
      attemptId: attempt(),
      jobId: job.id,
      kind,
      tree,
      configHash: CONFIG_HASH,
      reportedVerdict: 'READY_TO_MERGE' as const,
      effectiveVerdict,
      report: review(),
      createdAt: 30,
    };
    storage.reports.insertReview(record);
    return record;
  };

  it('come back as they were stored', () => {
    const t = start();
    const { storage, next, job, attempt } = t;
    const iterationId = next('iteration');
    storage.iterations.insert({
      id: iterationId,
      jobId: job.id,
      number: 1,
      startTree: TREE,
      startedAt: 1,
    });
    const first = insertReview(t, 'CHANGES_REQUIRED', 'INITIAL');
    const planned = {
      id: next('plan'),
      attemptId: attempt(),
      iterationId,
      plan: plan(),
      createdAt: 31,
    };
    storage.reports.insertPlan(planned);
    const done = {
      id: next('report'),
      attemptId: attempt(),
      planId: planned.id,
      report: implementation(),
      actualPaths: ['src/a.ts'],
      createdAt: 32,
    };
    storage.reports.insertImplementation(done);
    expect(storage.reports.reviewsByJob(job.id)).toEqual([first]);
    expect(storage.reports.plansByJob(job.id)).toEqual([planned]);
    expect(storage.reports.implementationsByJob(job.id)).toEqual([done]);
  });

  it('allow one final review per content that passed, and any number of others', () => {
    const t = start();
    insertReview(t, 'NEEDS_INPUT');
    insertReview(t, 'CHANGES_REQUIRED');
    insertReview(t, 'CHANGES_REQUIRED');
    insertReview(t, 'READY_TO_MERGE');
    expect(() => insertReview(t, 'READY_TO_MERGE')).toThrow(/UNIQUE/);
    insertReview(t, 'READY_TO_MERGE', 'FINAL', 'b'.repeat(40));
    insertReview(t, 'READY_TO_MERGE', 'INITIAL');
  });
});

describe('sessions and usage', () => {
  it('are stored per attempt, and what the provider did not say stays unknown', () => {
    const { storage, next, attempt, job } = start();
    const attemptId = attempt();
    const session = {
      id: next('session'),
      attemptId,
      provider: 'fake',
      externalId: 's1',
      createdAt: 5,
    } as const;
    storage.agentRuns.addSession(session);
    storage.agentRuns.addSession({ ...session, id: next('session') });
    expect(storage.agentRuns.sessionsByAttempt(attemptId)).toEqual([session]);
    const usage = {
      id: next('usage'),
      attemptId,
      model: 'm',
      inputTokens: 10,
      cachedInputTokens: null,
      outputTokens: 0,
      providerCostEstimateUsd: null,
      raw: { a: 1 },
    };
    storage.agentRuns.addUsage(usage);
    expect(storage.agentRuns.usageByJob(job.id)).toEqual([usage]);
  });
});

describe('questions', () => {
  const ask = ({ storage, next, job }: ReturnType<typeof start>) =>
    storage.questions.insert({
      id: next('question'),
      jobId: job.id,
      attemptId: null,
      findingId: null,
      topicKey: 'topic',
      blocking: true,
      question: question(),
      createdAt: 30,
    });
  const answerTo = ({ next }: ReturnType<typeof start>, questionId: `qst_${string}`) => ({
    id: next('answer'),
    questionId,
    choiceId: 'keep',
    text: null,
    actor: 'james',
    client: 'cli' as const,
    createdAt: 31,
  });

  it('are open until answered, once', () => {
    const t = start();
    const { storage, job } = t;
    const asked = ask(t);
    expect(asked).toMatchObject({ status: 'OPEN', blocking: true, answer: null });
    const answer = answerTo(t, asked.id);
    const answered = storage.tx(() => storage.questions.answer(answer));
    expect(answered).toEqual({ ...asked, status: 'ANSWERED', answer });
    expect(storage.questions.get(asked.id)).toEqual(answered);
    expect(storage.questions.listByJob(job.id)).toEqual([answered]);
    const again = answerTo(t, asked.id);
    expect(codeOf(() => storage.tx(() => storage.questions.answer(again)))).toBe(
      'VERSION_CONFLICT',
    );
    const unknown = answerTo(t, 'qst_x');
    expect(codeOf(() => storage.tx(() => storage.questions.answer(unknown)))).toBe('NOT_FOUND');
    expect(codeOf(() => storage.questions.answer(again))).toBe('NOT_IN_TRANSACTION');
  });

  it('cannot be open twice on one topic', () => {
    const t = start();
    const first = ask(t);
    expect(() => ask(t)).toThrow(/UNIQUE/);
    t.storage.tx(() => t.storage.questions.answer(answerTo(t, first.id)));
    const second = ask(t);
    expect(second.status).toBe('OPEN');
    t.storage.questions.withdraw(second.id);
    expect(ask(t).status).toBe('OPEN');
    expect(
      codeOf(() => {
        t.storage.questions.withdraw(second.id);
      }),
    ).toBe('VERSION_CONFLICT');
  });
});

describe('checkpoints and validation runs', () => {
  it('record what was checked and how it ended', () => {
    const { storage, next, attempt, job } = start();
    const checkpoint = {
      id: next('checkpoint'),
      jobId: job.id,
      attemptId: attempt(),
      commitSha: 'c'.repeat(40),
      parentSha: 'b'.repeat(40),
      tree: TREE,
      createdAt: 30,
    };
    storage.checkpoints.insert(checkpoint);
    storage.checkpoints.setValidation(checkpoint.id, 'PASSED');
    expect(storage.checkpoints.listByJob(job.id)).toEqual([
      { ...checkpoint, validation: 'PASSED' },
    ]);
    expect(() => {
      storage.checkpoints.insert({ ...checkpoint, id: next('checkpoint'), attemptId: attempt() });
    }).toThrow(/UNIQUE/);

    const run = {
      id: next('validationRun'),
      attemptId: attempt(),
      kind: 'ITERATION' as const,
      tree: TREE,
      configHash: CONFIG_HASH,
      sandbox: 'fake',
      startedAt: 40,
    };
    storage.validations.start(run);
    expect(storage.validations.runsByJob(job.id)).toEqual([
      { ...run, finishedAt: null, results: [] },
    ]);
    const result = {
      id: next('checkResult'),
      runId: run.id,
      checkName: 'test',
      required: true,
      argv: ['npm', 'test'],
      outcome: 'FAILED' as const,
      exitCode: 1,
      durationMs: 5,
      failureSignature: null,
      preExisting: false,
      mutatedFiles: true,
      logSha256: null,
    };
    storage.validations.addResult(result);
    storage.validations.finish(run.id, 50);
    expect(storage.validations.runsByJob(job.id)).toEqual([
      { ...run, finishedAt: 50, results: [result] },
    ]);
    expect(
      codeOf(() => {
        storage.validations.finish(run.id, 60);
      }),
    ).toBe('NOT_FOUND');
    expect(
      codeOf(() => {
        storage.checkpoints.setValidation('chk_x', 'PASSED');
      }),
    ).toBe('NOT_FOUND');
  });
});

describe('approvals', () => {
  it('start undecided', () => {
    const { storage, next, job, repositoryId } = start();
    const approval = {
      id: next('approval'),
      jobId: job.id,
      repositoryId,
      kind: 'SCOPE' as const,
      subjectHash: SHA,
      subject: { paths: ['a.ts'] },
      createdAt: 30,
    };
    const stored = { ...approval, status: 'PENDING', actor: null, decidedAt: null };
    expect(storage.approvals.insert(approval)).toEqual(stored);
    expect(storage.approvals.get(approval.id)).toEqual(stored);
    expect(storage.approvals.listByJob(job.id)).toEqual([stored]);
    const granted = { ...stored, status: 'GRANTED', actor: 'ada', decidedAt: 9 };
    expect(
      storage.approvals.decide(approval.id, { status: 'GRANTED', actor: 'ada', at: 9 }),
    ).toEqual(granted);
    expect(
      codeOf(() =>
        storage.approvals.decide(approval.id, { status: 'DENIED', actor: 'bob', at: 10 }),
      ),
    ).toBe('VERSION_CONFLICT');
    expect(storage.approvals.get(approval.id)).toEqual(granted);
  });
});
