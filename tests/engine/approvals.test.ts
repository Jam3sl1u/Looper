import { answer } from '@reviewloop/provider-fake';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixAsPlanned, reportOf } from '../support/engine/agents.js';
import { createHarness, expectReady, type Harness } from '../support/engine/harness.js';

const ADA = { actor: 'ada', client: 'cli' } as const;
const pending = (h: Harness) => {
  const [approval, ...more] = h.storage.approvals
    .listByJob(h.jobId)
    .filter((a) => a.status === 'PENDING');
  if (!approval || more.length > 0) throw new Error('expected exactly one pending approval');
  return approval;
};
const decide = (h: Harness, decision: 'GRANT' | 'DENY', reason?: string) => {
  const { id, subjectHash } = pending(h);
  return h.engine.decide(id, { decision, subjectHash, reason: reason ?? null }, ADA);
};

/** The first fix also changes a file that the plan does not name. */
const outsideThePlan = () =>
  createHarness({
    files: { 'src/app.ts': 'BUG leak' },
    agents: {
      implementation: (call) => ({
        ...answer(reportOf(call)),
        edit: (dir) => {
          fixAsPlanned(call);
          if (call.nth === 1) writeFileSync(join(dir, 'other.ts'), 'surprise');
        },
      }),
    },
  });
/** The only problem is a check that failed before the review. */
const failingBefore = () =>
  createHarness({ base: { 'src/app.ts': 'BREAK' }, files: { 'src/app.ts': 'BREAK', b: '' } });

describe('a change outside the plan', () => {
  it('goes on after the approval, also after a restart, without another model call', async () => {
    const h = outsideThePlan();
    expect((await h.run()).state).toBe('AWAITING_APPROVAL');
    h.restart();
    expect((await h.run()).state).toBe('AWAITING_APPROVAL');
    decide(h, 'GRANT');
    await h.run();
    expectReady(h);
    expect(h.roles().filter((role) => role === 'implementation')).toHaveLength(1);
    expect(h.workspace.filesIn(h.job().worktreePath ?? '')).toHaveProperty(['other.ts']);
  });

  it('is undone when the user refuses it and tries again', async () => {
    const h = outsideThePlan();
    await h.run();
    expect(decide(h, 'DENY')).toMatchObject({ state: 'BLOCKED', reasonCode: 'APPROVAL_DENIED' });
    h.engine.resume(h.jobId, { kind: 'RETRY' });
    await h.run();
    expectReady(h);
    expect(h.workspace.filesIn(h.job().worktreePath ?? '')).toEqual({ 'src/app.ts': 'ok' });
    expect(h.workspace.checkpointsOf(h.job().worktreePath ?? '')).toHaveLength(1);
    const second = h.provider.calls.filter((call) => call.role === 'implementation')[1];
    expect(second?.prompt.task).toContain('that the user refused');
    expect(second?.prompt.task).toContain('other.ts');
  });
});

describe('a waiver', () => {
  it('needs a reason, and then lets the job end', async () => {
    const h = failingBefore();
    expect((await h.run()).state).toBe('AWAITING_APPROVAL');
    expect(() => decide(h, 'GRANT', ' ')).toThrow('say why');
    decide(h, 'GRANT', 'known since May');
    expect((await h.run()).state).toBe('READY_TO_MERGE');
    expect(h.storage.audit.list(1)).toMatchObject([
      {
        actor: 'ada',
        action: 'APPROVAL_GRANTED',
        detail: { client: 'cli', kind: 'WAIVER', reason: 'known since May' },
      },
    ]);
  });

  it('that is refused blocks the job, and trying again asks again', async () => {
    const h = failingBefore();
    await h.run();
    decide(h, 'DENY');
    h.engine.resume(h.jobId, { kind: 'RETRY' });
    expect((await h.run()).state).toBe('AWAITING_APPROVAL');
    pending(h);
  });
});

it('a decision counts once, and only for what was shown', async () => {
  const h = outsideThePlan();
  await h.run();
  const { id, subjectHash } = pending(h);
  const grant = (hash: string, approval: string = id) =>
    h.engine.decide(approval, { decision: 'GRANT', subjectHash: hash }, ADA);
  expect(() => grant('0'.repeat(64))).toThrow('not what was shown');
  expect(() => grant(subjectHash, 'apr_x')).toThrow('there is no approval');
  expect(h.job().state).toBe('AWAITING_APPROVAL');
  grant(subjectHash);
  expect(() => grant(subjectHash)).toThrow('does not wait');
});
