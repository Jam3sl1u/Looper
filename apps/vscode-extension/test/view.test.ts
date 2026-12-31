import { newsOf } from '@reviewloop/api-client';
import type { JobState, JobSummary } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import { jobEntry, statusOf } from '../src/view.js';

const job = (state: JobState, change: Partial<JobSummary> = {}): JobSummary =>
  ({
    id: 'job_1',
    state,
    sourceRef: 'refs/heads/feature',
    baseRef: 'refs/heads/main',
    repositoryPath: '/home/me/app',
    reasonDetail: null,
    iteration: 0,
    maxIterations: 5,
    openFindings: 0,
    finishedAt: null,
    ...change,
  }) as JobSummary;

describe('a job', () => {
  it.each<[JobState, string, string]>([
    ['QUEUED', 'queued', 'job.working'],
    ['IMPLEMENTING', 'implementing, round 2 of 5', 'job.working'],
    ['PAUSED', 'paused', 'job.stopped'],
    ['BLOCKED', 'needs your help', 'job.stopped'],
    ['AWAITING_APPROVAL', 'needs your approval', 'job.waiting'],
    ['READY_TO_MERGE', 'ready', 'job.ready'],
  ])('in state %s says "%s"', (state, description, menu) => {
    const iteration = state === 'IMPLEMENTING' ? 2 : 0;
    expect(jobEntry(job(state, { iteration }))).toMatchObject({ description, menu });
  });

  it('that has ended can only be looked at and removed', () => {
    expect(jobEntry(job('COMPLETED', { finishedAt: 1 })).menu).toBe('job.ended');
  });

  it('is news once, when it needs the user', () => {
    const ready = job('READY_TO_MERGE');
    expect(newsOf(job('FINALIZING' as JobState), ready)).toBe(
      'The review of feature (app) is ready.',
    );
    expect(newsOf(ready, ready)).toBeNull();
    expect(newsOf(job('QUEUED'), job('PLANNING'))).toBeNull();
    // Seen for the first time, such as after the editor started.
    expect(newsOf(undefined, ready)).toBeNull();
  });
});

it('the status bar counts what runs and what waits', () => {
  expect(statusOf(null).text).toContain('disconnect');
  expect(statusOf([]).text).toBe('ReviewLoop');
  const { text } = statusOf([
    job('PLANNING'),
    job('BLOCKED'),
    job('READY_TO_MERGE'),
    job('FAILED', { finishedAt: 1 }),
  ]);
  expect(text).toBe('ReviewLoop $(sync~spin) 1 $(bell-dot) 2');
});
