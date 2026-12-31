import { failure } from '@reviewloop/provider-fake';
import { expect, it } from 'vitest';
import { retryDelay } from '../../packages/core/src/engine/attempts.js';
import { until } from '../support/clock.js';
import { createHarness, expectReady, type Harness } from '../support/engine/harness.js';

const attemptsOf = (h: Harness) =>
  h.storage.attempts
    .listByJob(h.jobId)
    .filter((a) => a.stage === 'INITIAL_REVIEW')
    .map((a) => a.status);

it('an error that may pass by itself is tried again, each time as a new attempt', async () => {
  const h = createHarness({
    agents: { initialReview: ({ nth }) => (nth < 3 ? failure('TRANSIENT') : undefined) },
  });
  await h.run();
  expectReady(h);
  expect(attemptsOf(h)).toEqual(['FAILED', 'FAILED', 'SUCCEEDED']);
});

it('the third failure in a row stops the job', async () => {
  const h = createHarness({ agents: { initialReview: () => failure('TRANSIENT') } });
  expect(await h.run()).toMatchObject({ state: 'BLOCKED', reasonCode: 'PROVIDER_ERROR' });
  expect(attemptsOf(h)).toEqual(['FAILED', 'FAILED', 'FAILED']);
});

it('waits longer after each failure, never shorter than 2 s or longer than 60 s', () => {
  expect([1, 2, 3].map((n) => retryDelay(n, 1))).toEqual([2000, 8000, 32_000]);
  expect([1, 2, 9].map((n) => retryDelay(n, 0))).toEqual([2000, 4000, 30_000]);
  expect(retryDelay(9, 1)).toBe(60_000);
});

it('cancelling while it waits for the next try takes effect at once', async () => {
  const h = createHarness({ agents: { initialReview: () => failure('TRANSIENT') } });
  const running = h.engine.run(new AbortController().signal, { untilIdle: true });
  await until(() => attemptsOf(h).includes('FAILED'));
  h.engine.cancel(h.jobId);
  await running;
  expect(h.job().state).toBe('CANCELLED');
  expect(h.roles()).toHaveLength(1);
});

const HOUR = 3_600_000;
const endingAt = (resetsAt: number | undefined) => (resetsAt === undefined ? {} : { resetsAt });
const limited = (resetsAt: (h: Harness) => number | undefined): Harness => {
  const h: Harness = createHarness({
    agents: {
      initialReview: ({ nth }) =>
        nth === 1 ? failure('RATE_LIMITED', endingAt(resetsAt(h))) : undefined,
    },
  });
  return h;
};

it('a rate limited job goes on by itself when the limit is over, also after a restart', async () => {
  const h = limited(({ world }) => world.clock.now() + HOUR);
  expect(await h.run()).toMatchObject({ state: 'RATE_LIMITED', resumeState: 'INITIAL_REVIEW' });
  h.restart();
  expect((await h.run()).state).toBe('RATE_LIMITED');
  // As after the computer slept.
  h.world.clock.advance(HOUR);
  await h.run();
  expectReady(h);
  expect(h.path()).toContain('T27');
});

it('waits for the user when nobody knows when the limit ends', async () => {
  const h = limited(() => undefined);
  await h.run();
  h.world.clock.advance(100 * HOUR);
  expect((await h.run()).state).toBe('RATE_LIMITED');
  h.engine.resume(h.jobId);
  await h.run();
  expectReady(h);
});
