import type { ReasonCode, Remedy } from '@reviewloop/contracts';
import { answer, type FakeCall } from '@reviewloop/provider-fake';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planOf, replaceIn, reportOf, thePlan } from '../support/engine/agents.js';
import {
  CHECKS,
  createHarness,
  expectReady,
  type Harness,
  type HarnessOptions,
  NO_FINAL,
} from '../support/engine/harness.js';

const settings = (more: string) => `${CHECKS}\n${NO_FINAL}\n${more}`;

/** Runs until the job stops for this reason, without ever having been ready. */
async function stops(reason: ReasonCode, options: HarnessOptions): Promise<Harness> {
  const h = createHarness({ files: { 'src/app.ts': 'BUG a' }, ...options });
  expect(await h.run()).toMatchObject({ state: 'BLOCKED', reasonCode: reason });
  expect(h.path()).not.toContain('T15');
  return h;
}
async function goesOn(h: Harness, remedy: Remedy): Promise<void> {
  h.engine.resume(h.jobId, remedy);
  await h.run();
  expectReady(h);
}
const edit = (call: FakeCall, change: () => void) => ({ ...answer(reportOf(call)), edit: change });
/** A fix that swaps one bug for the other. */
const swap = (call: FakeCall) => {
  const bug = thePlan(call).targets[0]?.rootCause;
  return edit(call, () => {
    replaceIn(call.request.workspace, 'src/app.ts', /BUG \w/g, bug === 'a' ? 'BUG b' : 'BUG a');
  });
};

describe('S06: a loop that does not converge stops', () => {
  it('when a fix brings back earlier code', async () => {
    const h = await stops('OSCILLATION', {
      agents: { implementation: (call) => (call.nth <= 2 ? swap(call) : undefined) },
    });
    // The code that came back was never committed.
    expect(h.storage.checkpoints.listByJob(h.jobId)).toHaveLength(1);
    expect(() => h.engine.resume(h.jobId, { kind: 'RETRY' })).toThrow('guidance');
    await goesOn(h, { kind: 'RETRY', guidance: 'fix both' });
    expect(h.provider.calls.findLast((c) => c.role === 'implementation')?.prompt.task).toContain(
      'fix both',
    );
  });

  it.each([
    ['files', 'limits: { maxChangedFiles: 1 }'],
    ['lines', 'limits: { maxChangedLines: 3 }'],
  ])('when one fix changes too many %s', async (_, limit) => {
    const h = await stops('BROAD_EDIT', {
      settings: settings(limit),
      agents: {
        planning: (call) => {
          const plan = planOf(call);
          const [target] = plan.targets;
          if (!target) return undefined;
          const changes = [...target.changes, { path: 'more.ts', intent: 'x' }];
          return answer({ ...plan, targets: [{ ...target, changes }] });
        },
        implementation: (call) =>
          call.nth === 1
            ? edit(call, () => {
                replaceIn(call.request.workspace, 'src/app.ts', 'BUG a', 'ok');
                writeFileSync(join(call.request.workspace, 'more.ts'), '1\n2\n3\n4');
              })
            : undefined,
      },
    });
    await goesOn(h, { kind: 'RETRY', guidance: 'only the bug' });
    expect(h.workspace.filesIn(h.job().worktreePath ?? '')).toEqual({ 'src/app.ts': 'ok' });
  });

  it('when it has worked for too long. Time in which it waits does not count', async () => {
    const h: Harness = createHarness({
      files: { 'src/app.ts': 'BUG a' },
      settings: settings('limits: { jobActiveTime: 2m }'),
      agents: {
        initialReview: () => {
          h.world.clock.advance(50_000);
          return undefined;
        },
        planning: async () => {
          await h.world.clock.pass(120_000);
          return undefined;
        },
      },
    });
    expect(await h.run()).toMatchObject({
      state: 'BLOCKED',
      reasonCode: 'JOB_TIME_LIMIT',
      resumeState: 'IMPLEMENTING',
    });
    h.world.clock.advance(10 * 3_600_000);
    await goesOn(h, { kind: 'RAISE_LIMIT', limit: 'jobActiveTime', value: 3_600_000 });
  });
});
