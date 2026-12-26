import { answer, failure } from '@reviewloop/provider-fake';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { planOf, replaceIn, reportOf, reviewOf } from '../support/engine/agents.js';
import {
  CHECKS,
  createHarness,
  expectReady,
  type Harness,
  type HarnessOptions,
  NO_FINAL,
} from '../support/engine/harness.js';

let last: Harness | undefined;
const run = async (options: HarnessOptions) => {
  last = createHarness({ files: { 'src/app.ts': 'BUG leak' }, ...options });
  await last.run();
  return last;
};
const wasReady = (h: Harness | undefined): boolean =>
  h?.path().some((id) => id === 'T15' || id === 'T17') ?? false;

describe('a failure never looks like success', () => {
  afterEach(() => {
    expect(wasReady(last)).toBe(false);
    last = undefined;
  });

  it.each(['initialReview', 'planning', 'implementation', 'followUp'] as const)(
    'provider failure in %s',
    async (role) => {
      const h = await run({ agents: { [role]: () => failure('PROVIDER_ERROR') } });
      expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'PROVIDER_ERROR' });
    },
  );

  it.each(['initialReview', 'planning', 'implementation', 'followUp'] as const)(
    'nonsense from %s',
    async (role) => {
      const h = await run({ agents: { [role]: () => answer('All good, merge it!') } });
      expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'INVALID_AGENT_OUTPUT' });
    },
  );

  it('a reviewer that says ready while its own finding is open', async () => {
    const h = await run({
      agents: {
        implementation: (call) => answer(reportOf(call)),
        followUp: (call) => answer(reviewOf(call, { verdict: 'READY_TO_MERGE' })),
      },
    });
    expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'REPEATED_FINDING' });
  });

  it('a reviewer that reviewed other content', async () => {
    const h = await run({
      agents: {
        initialReview: (call) =>
          answer(
            reviewOf(call, {
              verdict: 'READY_TO_MERGE',
              findings: [],
              reviewedContentHash: 'f'.repeat(40),
            }),
          ),
      },
    });
    expect(h.job()).toMatchObject({ reasonCode: 'INVALID_AGENT_OUTPUT' });
  });

  it('an implementer that claims a fix but changes nothing', async () => {
    const h = await run({ agents: { implementation: (call) => answer(reportOf(call)) } });
    expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'REPEATED_FINDING' });
    expect(h.job().iteration).toBe(2);
  });

  it('more iterations than allowed', async () => {
    const h = await run({
      settings: `${CHECKS}\n${NO_FINAL}\nworkflow: { maxIterations: 2 }`,
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            writeFileSync(join(dir, 'src/app.ts'), `BUG number${call.nth}`);
          },
        }),
      },
    });
    expect(h.job()).toMatchObject({
      state: 'BLOCKED',
      reasonCode: 'MAX_ITERATIONS',
      iteration: 2,
    });
  });

  it('a check that the fix breaks, whatever the reviewer says', async () => {
    const h = await run({
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            replaceIn(dir, 'src/app.ts', /BUG leak|ok|BREAK.*/g, `BREAK new`);
          },
        }),
        followUp: (call) => answer(reviewOf(call, { verdict: 'READY_TO_MERGE', findings: [] })),
      },
    });
    expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'REPEATED_FINDING' });
    const check = h.storage.findings.listByJob(h.jobId).at(-1);
    expect(check).toMatchObject({ category: 'VALIDATION', blocking: true });
  });

  it('a planner that wants to argue a failed check away', async () => {
    const h = await run({
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            writeFileSync(join(dir, 'src/app.ts'), 'BREAK new');
          },
        }),
        planning: (call) =>
          call.nth === 1 ? undefined : answer(planOf(call, () => 'FALSE_POSITIVE')),
      },
    });
    expect(h.job()).toMatchObject({ state: 'BLOCKED', reasonCode: 'INVALID_AGENT_OUTPUT' });
  });

  it('a required check that failed before the change needs a waiver', async () => {
    const h = await run({ files: { 'src/app.ts': 'BREAK old' } });
    expect(h.job()).toMatchObject({ state: 'AWAITING_APPROVAL' });
    expect(h.findings()).toEqual([]);
    expect(h.storage.approvals.listByJob(h.jobId)).toMatchObject([
      {
        kind: 'WAIVER',
        status: 'PENDING',
        subject: { checkName: 'test', failureSignature: 'broken-old', preExisting: true },
      },
    ]);
  });

  it.each(['feature', 'main'])('%s moving during the job', async (ref) => {
    const h: Harness = createHarness({
      agents: {
        initialReview: () => {
          h.workspace.commitRef(ref, { 'src/app.ts': 'newer' }, ref);
          return undefined;
        },
      },
    });
    last = h;
    expect(await h.run()).toMatchObject({ state: 'STALE', resumeState: 'FINAL_VERIFICATION' });
  });

  it('a branch deleted during the job', async () => {
    const h: Harness = createHarness({
      agents: {
        initialReview: () => {
          h.workspace.deleteRef('feature');
          return undefined;
        },
      },
    });
    last = h;
    expect(await h.run()).toMatchObject({ state: 'STALE' });
  });
});

it('a check that the fix breaks is repaired like any finding, and only the check closes it', async () => {
  const h = createHarness({
    files: { 'src/app.ts': 'BUG leak' },
    agents: {
      implementation: (call) => ({
        ...answer(reportOf(call)),
        edit: (dir) => {
          writeFileSync(join(dir, 'src/app.ts'), call.nth === 1 ? 'BREAK new' : 'ok');
        },
      }),
    },
  });
  await h.run();
  expectReady(h);
  const history = h.storage.findings.historyByJob(h.jobId).at(-1);
  expect(h.findings().map(([, status]) => status)).toEqual(['VERIFIED', 'VERIFIED']);
  expect(h.storage.findings.listByJob(h.jobId)[1]?.category).toBe('VALIDATION');
  expect(history).toBeDefined();
  expect(
    h.storage.findings
      .historyByJob(h.jobId)
      .filter((x) => x.toStatus === 'VERIFIED')
      .map((x) => x.actor),
  ).toEqual(['reviewer', 'engine']);
  expect(h.storage.checkpoints.listByJob(h.jobId).map((c) => c.validation)).toEqual([
    'FAILED',
    'PASSED',
  ]);
});
