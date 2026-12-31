import { answer } from '@reviewloop/provider-fake';
import { describe, expect, it } from 'vitest';
import { reviewOf } from '../support/engine/agents.js';
import { canRunChecks, makeSlice } from '../support/slice.js';

// The whole program with real Git and real checks. Only the models are scripted.
describe.skipIf(!canRunChecks)('reviewloop start', () => {
  it('S01: approves a branch without problems, and changes nothing', async () => {
    const slice = makeSlice();
    const { code, job, stderr } = await slice.start();
    expect(code).toBe(0);
    expect(job).toMatchObject({
      state: 'READY_TO_MERGE',
      sourceRef: 'refs/heads/feature',
      baseRef: 'refs/heads/main',
      iteration: 0,
      findings: [],
      checks: [{ name: 'test', outcome: 'PASSED', preExisting: false, comparison: null }],
    });
    expect(slice.roles()).toEqual(['initialReview']);
    expect(slice.repo.git('rev-parse', job.branch ?? '')).toBe(
      slice.repo.git('rev-parse', 'feature'),
    );
    expect(stderr).toContain('INITIAL_REVIEW\n');
  });

  it('S02: fixes a problem on its own branch', async () => {
    const slice = makeSlice({ files: { 'src/app.ts': 'one\nBUG leak\nthree\n' } });
    const source = slice.repo.git('rev-parse', 'feature');
    const { code, job } = await slice.start();
    expect(code).toBe(0);
    expect(job).toMatchObject({
      state: 'READY_TO_MERGE',
      iteration: 1,
      openFindings: 0,
      // The line is gone with the problem.
      findings: [{ id: 'F1', status: 'VERIFIED', title: 'leak', file: 'src/app.ts', line: null }],
    });
    expect(slice.show(job.branch, 'src/app.ts')).toBe('one\nok\nthree');
    expect(slice.repo.git('rev-parse', 'feature')).toBe(source);
    // One commit on top of the source, so that it can be merged as it is.
    expect(slice.repo.git('rev-parse', `${job.branch ?? ''}^`)).toBe(source);
  });

  it('S03: goes on until the last problem is gone, one that a fix caused included', async () => {
    const slice = makeSlice({
      files: { 'src/a.ts': 'BUG one\n', 'src/b.ts': 'fine\n' },
      agents: {
        // Sees the second problem only later.
        initialReview: (call) => {
          const review = reviewOf(call);
          return answer({ ...review, findings: review.findings.slice(0, 1) });
        },
      },
    });
    slice.repo.commit('more', { 'src/b.ts': 'BUG two\n' });
    const { code, job } = await slice.start();
    expect(code).toBe(0);
    expect(job).toMatchObject({ state: 'READY_TO_MERGE', iteration: 2, openFindings: 0 });
    expect(job.findings.map((f) => f.title)).toEqual(['one', 'two']);
    expect(slice.show(job.branch, 'src/a.ts')).toBe('ok');
    expect(slice.show(job.branch, 'src/b.ts')).toBe('ok');
  });

  it('prints a report for people', async () => {
    const slice = makeSlice({ files: { 'src/app.ts': 'BUG leak\n' } });
    slice.repo.write({ 'src/app.ts': 'not committed\n' });
    const { code, stdout, stderr } = await slice.run(['start', '--accept-data-notice']);
    expect(code).toBe(0);
    expect(stdout).toMatch(/^Job job_\w{26}: READY_TO_MERGE\n/);
    expect(stdout).toContain('  F1  VERIFIED  MEDIUM  leak  src/app.ts\n');
    expect(stdout).toContain('  test: PASSED\n');
    expect(stdout).toMatch(/reviewloop jobs apply job_/);
    expect(stderr).toContain('Not reviewed: 1 file(s)');
  });
});

describe.skipIf(!canRunChecks)('reviewloop jobs resume', () => {
  it('goes on after a pause, and does not pay twice for what was done', async () => {
    const slice = makeSlice({
      files: { 'src/app.ts': 'BUG leak\n' },
      agents: {
        planning: async ({ nth }) => {
          if (nth > 1) return undefined;
          const { items } = await slice.client.list();
          await slice.client.pause(items[0]?.id ?? '');
          return undefined;
        },
      },
    });
    const paused = await slice.start();
    expect(paused).toMatchObject({ code: 4, job: { state: 'PAUSED' } });
    const { id } = paused.job;
    const { code, stdout } = await slice.run(['jobs', 'resume', id, '--json']);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ id, state: 'READY_TO_MERGE', iteration: 1 });
    expect(slice.roles().filter((role) => role === 'initialReview')).toHaveLength(1);
    // A second time there is nothing to do.
    const calls = slice.provider.calls.length;
    expect((await slice.run(['jobs', 'resume', id])).code).toBe(0);
    expect(slice.provider.calls).toHaveLength(calls);
  });

  it('is not needed after Ctrl-C, because the review runs in the background', async () => {
    const controller = new AbortController();
    const gone = Promise.withResolvers<undefined>();
    const slice = makeSlice({
      files: { 'src/app.ts': 'BUG leak\n' },
      agents: {
        planning: () => {
          controller.abort();
          return gone.promise;
        },
      },
    });
    const { signal } = controller;
    const left = await slice.run(['start', '--accept-data-notice'], { signal });
    expect(left.code).toBe(4);
    expect(left.stderr).toContain('goes on in the background');
    const id = /reviewloop jobs pause (job_\w+)/.exec(left.stderr)?.[1] ?? '';
    gone.resolve(undefined);
    const { code, stdout } = await slice.run(['jobs', 'follow', id, '--json']);
    expect(code).toBe(0);
    const lines = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { state?: string });
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.at(-1)?.state).toBe('READY_TO_MERGE');
  });
});
