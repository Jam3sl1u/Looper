import { answer } from '@reviewloop/provider-fake';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixAsPlanned, reportOf } from '../support/engine/agents.js';
import { createCrash } from '../support/engine/crash.js';
import {
  createHarness,
  expectReady,
  type Harness,
  type HarnessOptions,
} from '../support/engine/harness.js';

const BUG = { files: { 'src/app.ts': 'BUG leak' } };

/** Runs until the n-th call with this name and dies there. */
async function crashAt(h: Harness, name: string, when: 'before' | 'after', nth = 1): Promise<void> {
  const probe = createHarness(BUG);
  const counter = createCrash();
  probe.restart(counter.wrap);
  await probe.run();
  const at = counter.calls.flatMap((call, i) => (call === name ? [i + 1] : []))[nth - 1];
  if (at === undefined) throw new Error(`there is no call ${nth} of ${name}`);
  h.restart(createCrash({ nth: at, when }).wrap);
  await expect(h.run()).rejects.toThrow('the engine is dead');
}
const start = (options: HarnessOptions = {}): Harness => createHarness({ ...BUG, ...options });
const eventsOf = (h: Harness): string[] =>
  h.storage.events.listAfter({ seq: 0, jobId: h.jobId, limit: 999 }).map((e) => e.type);

describe('after a crash', () => {
  it('during a review, the review runs again as a new attempt', async () => {
    const h = start();
    await crashAt(h, 'provider.run', 'after');
    expect(h.storage.attempts.active(h.jobId)).toMatchObject({ stage: 'INITIAL_REVIEW' });
    h.restart();
    await h.run();
    expectReady(h);
    const reviews = h.storage.attempts
      .listByJob(h.jobId)
      .filter((a) => a.stage === 'INITIAL_REVIEW');
    expect(reviews.map((a) => [a.ordinal, a.status])).toEqual([
      [1, 'INTERRUPTED'],
      [2, 'SUCCEEDED'],
    ]);
    expect(eventsOf(h)).toContain('ATTEMPT_INTERRUPTED');
  });

  it('C2: a worktree that was created but not recorded is used', async () => {
    const h = start();
    await crashAt(h, 'git.prepare', 'after');
    expect(h.job().worktreePath).toBeNull();
    h.restart();
    await h.run();
    expectReady(h);
  });

  it('C4: half-done work is saved and removed, and the agent starts again', async () => {
    const h = start({
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            if (call.nth === 1) writeFileSync(join(dir, 'half.ts'), 'half');
            else fixAsPlanned(call);
          },
        }),
      },
    });
    await crashAt(h, 'provider.run', 'after', 3);
    h.restart();
    await h.run();
    expectReady(h);
    expect(h.roles().filter((role) => role === 'implementation')).toHaveLength(2);
    expect(h.workspace.filesIn(h.job().worktreePath ?? '')).toEqual({ 'src/app.ts': 'ok' });
    expect(eventsOf(h)).toContain('CHANGES_DISCARDED');
  });

  it('C5: a checkpoint that was committed but not recorded is adopted', async () => {
    const h = start();
    await crashAt(h, 'git.checkpoint', 'after');
    expect(h.storage.checkpoints.listByJob(h.jobId)).toEqual([]);
    h.restart();
    await h.run();
    expectReady(h);
    expect(h.roles()).toEqual(['initialReview', 'planning', 'implementation', 'followUp']);
    expect(eventsOf(h)).toContain('CHECKPOINT_ADOPTED');
    const [checkpoint] = h.storage.checkpoints.listByJob(h.jobId);
    expect(h.workspace.checkpointsOf(h.job().worktreePath ?? '')).toEqual([checkpoint?.commitSha]);
    expect(h.storage.attempts.get(checkpoint?.attemptId ?? '')?.status).toBe('INTERRUPTED');
  });

  it('C5: the scope is checked again before a checkpoint is adopted', async () => {
    const h = start({
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            writeFileSync(join(dir, 'other.ts'), 'surprise');
          },
        }),
      },
    });
    await crashAt(h, 'git.checkpoint', 'after');
    h.restart();
    expect(await h.run()).toMatchObject({ state: 'AWAITING_APPROVAL' });
    expect(h.storage.checkpoints.listByJob(h.jobId)).toEqual([]);
  });

  it.each(['PLANNING', 'IMPLEMENTING', 'VALIDATING', 'FOLLOW_UP_REVIEW'])(
    'C6: a commit that is not ours stops the job in %s, and nothing is changed',
    async (stage) => {
      const h = start();
      const nth = { PLANNING: 2, IMPLEMENTING: 3, VALIDATING: 2, FOLLOW_UP_REVIEW: 4 }[stage];
      await crashAt(h, stage === 'VALIDATING' ? 'checks.run' : 'provider.run', 'before', nth);
      expect(h.job().state).toBe(stage);
      const path = h.job().worktreePath ?? '';
      writeFileSync(join(path, 'mine.ts'), 'by hand');
      h.workspace.commitIn(path);
      writeFileSync(join(path, 'mine.ts'), 'and more');
      const before = await h.workspace.snapshot(path);
      const calls = h.roles().length;
      h.restart();
      expect(await h.run()).toMatchObject({
        state: 'BLOCKED',
        reasonCode: 'AMBIGUOUS_STATE',
        resumeState: stage,
      });
      expect(await h.workspace.snapshot(path)).toEqual(before);
      expect(h.roles()).toHaveLength(calls);

      h.engine.resume(h.jobId, { kind: 'DISCARD_PARTIAL_WORK' });
      await h.run();
      expectReady(h);
      const events = h.storage.events.listAfter({ seq: 0, jobId: h.jobId, limit: 999 });
      const kept = events.find((e) => e.type === 'CHANGES_DISCARDED');
      expect(kept?.payload).toMatchObject({ why: 'the user gave it up' });
      expect(h.workspace.filesIn(path)).not.toHaveProperty('mine.ts');
    },
  );
});

it('a restart changes nothing about a job that waits', async () => {
  const h = start({
    agents: { planning: () => ({ answer: { error: 'NOT_AUTHENTICATED' } }) },
  });
  const waiting = await h.run();
  expect(waiting.state).toBe('BLOCKED');
  const events = eventsOf(h);
  h.restart();
  expect(await h.run()).toEqual(waiting);
  expect(eventsOf(h)).toEqual(events);
});
