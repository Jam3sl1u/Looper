import type { JobReport } from '@reviewloop/runtime';
import { describe, expect, it } from 'vitest';
import { exitCodeOf, formatJob } from '../src/commands/job.js';
import { plain, toJson } from '../src/text.js';

const job = (change: Partial<JobReport> = {}): JobReport => ({
  schemaVersion: '1.0',
  id: 'job_1',
  repositoryId: 'repo_1',
  repositoryPath: "/home/me/it's here",
  profile: 'standard',
  state: 'READY_TO_MERGE',
  resumeState: null,
  reasonCode: null,
  reasonDetail: null,
  retryAt: null,
  sourceRef: 'refs/heads/feature',
  baseRef: 'refs/heads/main',
  sourceCommit: null,
  baseCommit: null,
  branch: 'reviewloop/job-1',
  iteration: 1,
  maxIterations: 5,
  openFindings: 0,
  openQuestions: 0,
  pendingApprovals: 0,
  supersedesJobId: null,
  version: 1,
  lastSeq: 1,
  createdAt: 0,
  updatedAt: 0,
  finishedAt: null,
  worktreePath: '/w',
  findings: [],
  checks: [],
  approvals: [],
  questions: [],
  ...change,
});

describe('a report', () => {
  it.each<[JobReport['state'], number, string]>([
    ['READY_TO_MERGE', 0, `git -C '/home/me/it'\\''s here' merge reviewloop/job-1`],
    ['STALE', 5, '--supersedes job_1'],
    ['BLOCKED', 4, '--supersedes job_1'],
    ['FAILED', 6, '--supersedes job_1'],
    ['CANCELLED', 6, '--supersedes job_1'],
    ['PAUSED', 4, 'reviewloop jobs resume job_1'],
    ['PLANNING', 4, 'reviewloop jobs resume job_1'],
    ['AWAITING_HUMAN_INPUT', 4, 'reviewloop jobs answer job_1'],
  ])('of a job in state %s has code %i and says what to do', (state, code, step) => {
    expect(exitCodeOf({ state })).toBe(code);
    expect(formatJob(job({ state }))).toContain(step);
  });

  it('says when to try again', () => {
    const text = formatJob(job({ state: 'RATE_LIMITED', retryAt: 0 }));
    expect(text).toContain('after 1970-01-01T00:00:00.000Z: reviewloop jobs resume job_1');
  });

  it('says what needs an approval', () => {
    const approvals = [
      { id: 'apr_1', kind: 'WAIVER', subject: { checkName: 'te\nst' }, subjectHash: 'h' },
    ] as const;
    const text = formatJob(job({ state: 'AWAITING_APPROVAL', approvals }));
    expect(text).toContain(
      'Needs your approval\n  apr_1  To accept that a required check fails\n    checkName: te st\n',
    );
  });

  it('says that nothing was changed', () => {
    const text = formatJob(job({ iteration: 0 }));
    expect(text).toContain('Nothing had to be changed.');
    expect(text).not.toContain('merge reviewloop');
  });

  it('marks what a check cannot tell', () => {
    const check = { name: 'test', required: true, outcome: 'FAILED', preExisting: true } as const;
    const marked = (comparison: 'coarse' | 'precise') =>
      formatJob(job({ checks: [{ ...check, comparison }] }));
    expect(marked('coarse')).toContain('test: FAILED (failed before the review too; comparison: c');
    expect(marked('precise')).not.toContain('coarse');
  });

  it('cannot be forged by a title', () => {
    const title = 'x\n  F2  VERIFIED\u001b[2J\u009b2J\u202e';
    const finding = { id: 'F1', status: 'OPEN', severity: 'LOW', blocking: false, title } as const;
    const text = formatJob(job({ findings: [{ ...finding, file: 'a\rb', line: 3 }] }));
    expect(text).toContain('  F1  OPEN  LOW  x   F2  VERIFIED [2J 2J   a b:3\n');
  });
});

it('text for a terminal has no control characters', () => {
  const text = 'a\u0000\u001b]0;x\u0007\u2028\u2066é漢\u{1f600}';
  expect(plain(text)).toBe('a  ]0;x   é漢\u{1f600}');
  expect(toJson({ text })).not.toMatch(/[\u2028\u2066]|(?!\n)\p{Cc}/u);
  expect(JSON.parse(toJson({ text }))).toEqual({ text });
});
