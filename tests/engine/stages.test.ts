import { answer } from '@reviewloop/provider-fake';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fixAsPlanned,
  planOf,
  question,
  reportOf,
  reviewOf,
  section,
} from '../support/engine/agents.js';
import { touch } from '../support/engine/fake-checks.js';
import { CHECKS, createHarness, expectReady, NO_FINAL } from '../support/engine/harness.js';

const BUG = { 'src/app.ts': 'one\nBUG leak\ntwo' };

describe('preparation', () => {
  it('goes from the queue to a ready branch', async () => {
    const h = createHarness();
    await h.run();
    expectReady(h);
    expect(h.path()).toEqual(['T01', 'T02', 'T03', 'T04', 'T05', 'T07', 'T15']);
    expect(h.roles()).toEqual(['initialReview']);
    expect(h.storage.outbox.claimDue(h.world.clock.now(), 9)).toMatchObject([{ kind: 'READY' }]);
  });

  it('fails for a branch that does not exist', async () => {
    const h = createHarness();
    h.workspace.deleteRef('feature');
    expect(await h.run()).toMatchObject({
      state: 'FAILED',
      reasonDetail: 'there is no ref feature',
    });
  });

  it('stops without checks before any model is called, unless the user accepted that', async () => {
    const h = createHarness({ settings: NO_FINAL });
    expect(await h.run()).toMatchObject({
      state: 'BLOCKED',
      reasonCode: 'CHECKS_NOT_CONFIGURED',
    });
    expect(h.roles()).toEqual([]);

    const accepted = createHarness({ settings: NO_FINAL });
    accepted.storage.repositories.acceptNoChecks(accepted.job().repositoryId, 1);
    expect(await accepted.run()).toMatchObject({ state: 'READY_TO_MERGE' });
  });
});

describe('setup and checks', () => {
  const settings = `setup: [{ name: install, argv: [i] }, { name: build, argv: [b] }]\n${CHECKS}\n${NO_FINAL}`;

  it('run in order, and a failed setup step skips the rest', async () => {
    const good = createHarness({ settings });
    await good.run();
    expect(good.checks.calls.map((c) => [c.kind, c.command.name])).toEqual([
      ['SETUP', 'install'],
      ['SETUP', 'build'],
      ['BASELINE', 'test'],
    ]);

    const h = createHarness({
      settings,
      checks: ({ command }) => (command.name === 'install' ? { outcome: 'FAILED' } : undefined),
    });
    expect(await h.run()).toMatchObject({ state: 'BLOCKED', reasonCode: 'SETUP_FAILED' });
    const [run] = h.storage.validations.runsByJob(h.jobId);
    expect(run?.results.map((r) => r.outcome)).toEqual(['FAILED', 'SKIPPED']);
    expect(h.roles()).toEqual([]);
  });

  it('that cannot run at all are not a failure of the code', async () => {
    const h = createHarness({ checks: () => ({ outcome: 'ERROR', exitCode: null }) });
    expect(await h.run()).toMatchObject({ state: 'BLOCKED', reasonCode: 'CHECK_INFRASTRUCTURE' });
    expect(h.findings()).toEqual([]);
  });

  it('stop the job when there is no sandbox', async () => {
    const h = createHarness({ checks: () => 'no sandbox' });
    expect(await h.run()).toMatchObject({ state: 'BLOCKED', reasonCode: 'SANDBOX_UNAVAILABLE' });
  });

  it('that change files are reported, and the change is undone but kept', async () => {
    const h = createHarness({
      checks: (request) => {
        touch(request);
        return undefined;
      },
    });
    await h.run();
    expectReady(h);
    const [run] = h.storage.validations.runsByJob(h.jobId).filter((r) => r.kind === 'BASELINE');
    expect(run?.results).toMatchObject([{ mutatedFiles: true }]);
    expect(h.workspace.filesIn(h.job().worktreePath ?? '')).toEqual({ 'src/app.ts': 'ok' });
    const events = h.storage.events.listAfter({ seq: 0, jobId: h.jobId, limit: 99 });
    const discarded = events.find((e) => e.type === 'CHANGES_DISCARDED')?.payload['sha256'];
    expect(h.storage.artifacts.get(String(discarded)).toString()).toContain('+formatted');
  });
});

describe('the implementer', () => {
  it('may add tests, but needs approval for other files outside the plan', async () => {
    const h = createHarness({
      files: BUG,
      settings: `${CHECKS}\n${NO_FINAL}\ntestGlobs: ["**/*.test.ts"]`,
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            fixAsPlanned(call);
            writeFileSync(join(dir, 'src/app.test.ts'), 'a test');
            writeFileSync(join(dir, 'other.ts'), 'surprise');
          },
        }),
      },
    });
    expect(await h.run()).toMatchObject({
      state: 'AWAITING_APPROVAL',
      resumeState: 'IMPLEMENTING',
    });
    expect(h.storage.approvals.listByJob(h.jobId)).toMatchObject([
      { kind: 'SCOPE', status: 'PENDING', subject: { paths: ['other.ts'] } },
    ]);
    expect(h.findings()).toEqual([['leak', 'IN_PROGRESS']]);
    // Nothing is recorded as done, but the work is safe in a commit.
    expect(h.storage.checkpoints.listByJob(h.jobId)).toEqual([]);
    expect(h.workspace.checkpointsOf(h.job().worktreePath ?? '')).toHaveLength(1);
  });

  it('that adds only a test goes on without asking', async () => {
    const h = createHarness({
      files: BUG,
      settings: `${CHECKS}\n${NO_FINAL}\ntestGlobs: ["**/*.test.ts"]`,
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            fixAsPlanned(call);
            writeFileSync(join(dir, 'src/app.test.ts'), 'a test');
          },
        }),
      },
    });
    await h.run();
    expectReady(h);
    expect(h.storage.reports.implementationsByJob(h.jobId)[0]?.actualPaths).toEqual([
      'src/app.test.ts',
      'src/app.ts',
    ]);
  });

  it('that changes nothing has used up an attempt', async () => {
    const h = createHarness({
      files: BUG,
      agents: { implementation: (call) => answer(reportOf(call)) },
    });
    expect(await h.run()).toMatchObject({ state: 'BLOCKED', reasonCode: 'REPEATED_FINDING' });
    expect(h.storage.checkpoints.listByJob(h.jobId)).toEqual([]);
    expect(h.storage.findings.listByJob(h.jobId)[0]).toMatchObject({ attemptCount: 2 });
  });

  it('can send the plan back once per iteration, then the user decides', async () => {
    const h = createHarness({
      files: BUG,
      agents: {
        implementation: (call) =>
          answer(
            reportOf(call, {
              outcome: 'INFEASIBLE',
              addressed: [],
              deviations: [`no ${call.nth}`],
            }),
          ),
      },
    });
    expect(await h.run()).toMatchObject({ state: 'AWAITING_HUMAN_INPUT', iteration: 1 });
    expect(h.path().slice(-4)).toEqual(['T08', 'T33', 'T08', 'T19']);
    expect(h.storage.questions.listByJob(h.jobId)).toMatchObject([
      { topicKey: 'engine-plan-infeasible-1', question: { context: 'no 1\n\nno 2' } },
    ]);
  });
});

describe('reviews', () => {
  it('keep the place of a finding that the last review only assessed', async () => {
    const h = createHarness({
      files: { 'src/app.ts': 'BUG one\nx\nBUG two' },
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            const text = call.nth === 1 ? 'new\nnew\nok\nx\nBUG two' : 'new\nnew\nok\nx\nok';
            writeFileSync(join(dir, 'src/app.ts'), text);
          },
        }),
      },
    });
    await h.run();
    expectReady(h);
    const second = h.provider.calls.filter((c) => c.role === 'planning')[1];
    if (!second) throw new Error('there was a second plan');
    const findings = section({ request: second, nth: 2 }, 'Findings to decide on');
    expect(JSON.parse(findings ?? '')).toMatchObject([{ id: 'F2', startLine: 5, endLine: 5 }]);
  });

  it('that cannot finish ask the user', async () => {
    const h = createHarness({
      agents: {
        initialReview: (call) =>
          answer(reviewOf(call, { verdict: 'BLOCKED', summary: 'nothing to see' })),
      },
    });
    expect(await h.run()).toMatchObject({ state: 'AWAITING_HUMAN_INPUT' });
    expect(h.storage.questions.listByJob(h.jobId)).toMatchObject([
      { topicKey: 'engine-review-blocked', question: { context: 'nothing to see' } },
    ]);
  });

  it('with a question that does not block go on', async () => {
    const ask = [question({ blocking: false })];
    const h = createHarness({
      files: BUG,
      agents: {
        initialReview: (call) => answer(reviewOf(call, { questions: ask })),
        followUp: (call) => answer(reviewOf(call, { questions: ask })),
        planning: (call) => answer(planOf(call, undefined, { questions: ask })),
      },
    });
    await h.run();
    expectReady(h);
    expect(h.storage.questions.listByJob(h.jobId)).toHaveLength(1);
  });

  it('are not paid for again when only a limit stopped the job', async () => {
    const h = createHarness({
      files: BUG,
      settings: `${CHECKS}\n${NO_FINAL}\nworkflow: { maxIterations: 1 }`,
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            writeFileSync(join(dir, 'src/app.ts'), call.nth === 1 ? 'BUG other' : 'ok');
          },
        }),
      },
    });
    const stopped = await h.run();
    expect(stopped).toMatchObject({ state: 'BLOCKED', reasonCode: 'MAX_ITERATIONS' });
    const calls = h.roles().length;
    h.storage.jobs.update(
      h.jobId,
      stopped.version,
      { state: 'FOLLOW_UP_REVIEW', limits: { ...stopped.limits, maxIterations: 2 } },
      1,
    );
    await h.run();
    expectReady(h);
    expect(h.roles().slice(calls)).toEqual(['planning', 'implementation', 'followUp']);
  });
});
