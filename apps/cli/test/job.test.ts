import type { JobDetails, JobFinding } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import { exitCodeOf, formatJob } from '../src/commands/job.js';
import { plain, toJson } from '../src/text.js';

const ULID = '0'.repeat(26);
const ID = `job_${ULID}` as const;
const job = (change: Partial<JobDetails> = {}): JobDetails => ({
  schemaVersion: '1.0',
  id: ID,
  repositoryId: `repo_${ULID}`,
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
  remedies: [],
  resultCommit: 'a'.repeat(40),
  ...change,
});

describe('a report', () => {
  it.each<[JobDetails['state'], number, string]>([
    ['READY_TO_MERGE', 0, `reviewloop jobs apply ${ID}`],
    ['STALE', 5, `--supersedes ${ID}`],
    [
      'BLOCKED',
      4,
      `--repo '/home/me/it'\\''s here' --source refs/heads/feature --supersedes ${ID}`,
    ],
    ['FAILED', 6, `--supersedes ${ID}`],
    ['CANCELLED', 6, `--supersedes ${ID}`],
    ['PAUSED', 4, `reviewloop jobs resume ${ID}`],
    ['PLANNING', 4, `reviewloop jobs follow ${ID}`],
    ['AWAITING_HUMAN_INPUT', 4, `reviewloop jobs answer ${ID}`],
  ])('of a job in state %s has code %i and says what to do', (state, code, step) => {
    expect(exitCodeOf({ state })).toBe(code);
    expect(formatJob(job({ state }))).toContain(step);
  });

  it('says when to try again', () => {
    const text = formatJob(job({ state: 'RATE_LIMITED', retryAt: 0 }));
    expect(text).toContain('by itself after 1970-01-01T00:00:00.000Z');
  });

  it('says what needs an approval', () => {
    const approvals = [
      {
        id: `apr_${ULID}` as const,
        kind: 'WAIVER' as const,
        subject: { checkName: 'te\nst' },
        subjectHash: 'h',
      },
    ];
    const text = formatJob(job({ state: 'AWAITING_APPROVAL', approvals }));
    expect(text).toContain(
      `Needs your approval\n  apr_${ULID}  To accept that a required check fails\n    checkName: te st\n`,
    );
  });

  it('says how high a limit must become', () => {
    const limit = { name: 'jobActiveTime', value: 120_000 } as const;
    const remedies = [{ kind: 'RAISE_LIMIT', needsGuidance: false, limit } as const];
    const text = formatJob(job({ state: 'BLOCKED', remedies }));
    expect(text).toContain(`Allow more than 2 minutes: reviewloop jobs resume ${ID} --raise-limit`);
  });

  it('says that nothing was changed', () => {
    const text = formatJob(job({ resultCommit: null }));
    expect(text).toContain('Nothing had to be changed.');
    expect(text).not.toContain('jobs apply');
  });

  it('marks what a check cannot tell', () => {
    const check = { name: 'test', required: true, outcome: 'FAILED', preExisting: true } as const;
    const marked = (comparison: 'coarse' | 'precise') =>
      formatJob(job({ checks: [{ ...check, comparison, logSha256: null }] }));
    expect(marked('coarse')).toContain('test: FAILED (failed before the review too; comparison: c');
    expect(marked('precise')).not.toContain('coarse');
  });

  it('cannot be forged by a title', () => {
    const title = 'x\n  F2  VERIFIED\u001b[2J\u009b2J\u202e';
    const finding: JobFinding = {
      id: 'F1',
      status: 'OPEN',
      severity: 'LOW',
      blocking: false,
      title,
      description: 'd',
      evidence: 'e',
      recommendation: 'r',
      file: 'a\rb',
      line: 3,
    };
    const text = formatJob(job({ findings: [finding] }));
    expect(text).toContain('  F1  OPEN  LOW  x   F2  VERIFIED [2J 2J   a b:3\n');
  });
});

it('text for a terminal has no control characters', () => {
  const text = 'a\u0000\u001b]0;x\u0007\u2028\u2066é漢\u{1f600}';
  expect(plain(text)).toBe('a  ]0;x   é漢\u{1f600}');
  expect(toJson({ text })).not.toMatch(/[\u2028\u2066]|(?!\n)\p{Cc}/u);
  expect(JSON.parse(toJson({ text }))).toEqual({ text });
});
