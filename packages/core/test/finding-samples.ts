import type { ReportedFinding, ReviewResult } from '@reviewloop/contracts';
import { SequentialIds } from '../../../tests/support/ids.js';
import {
  fingerprint,
  type FindingRecord,
  type ReportedCandidate,
  track,
  type TrackedFinding,
} from '../src/index.js';

const ids = new SequentialIds();
export const JOB_ID = ids.next('job');

export const record = (change: Partial<FindingRecord> = {}): FindingRecord => {
  const base = {
    category: 'CORRECTNESS',
    file: 'src/auth/session.ts',
    symbol: 'issueToken',
    title: 'Expired session accepted',
    ...change,
  } as const;
  return {
    id: ids.next('finding'),
    jobId: JOB_ID,
    number: 1,
    status: 'OPEN',
    severity: 'HIGH',
    blocking: true,
    startLine: 84,
    endLine: 96,
    fingerprint: fingerprint(base, null),
    attemptCount: 0,
    disputeCount: 0,
    firstReviewId: null,
    createdAt: 1,
    updatedAt: 1,
    body: {
      origin: 'review',
      checkName: null,
      reporterId: 'R1',
      description: 'Validity is not checked.',
      evidence: 'expiresAt is never read before issuing',
      recommendation: '',
      confidence: null,
    },
    ...base,
  };
};

export const tracked = (
  change: Partial<FindingRecord> = {},
  more: Partial<Pick<TrackedFinding, 'dispute' | 'userDecision'>> = {},
): TrackedFinding => ({ ...track(record(change), []), ...more });

export const checkFinding = (change: Partial<FindingRecord> = {}): TrackedFinding =>
  tracked({
    category: 'VALIDATION',
    file: null,
    symbol: null,
    startLine: null,
    endLine: null,
    ...change,
    body: { ...record().body, origin: 'check', checkName: 'test' },
  });

export const reported = (change: Partial<ReportedFinding> = {}): ReportedFinding => ({
  reporterId: 'R1',
  existingFindingId: null,
  severity: 'HIGH',
  category: 'CORRECTNESS',
  file: 'src/auth/session.ts',
  symbol: 'issueToken',
  startLine: 84,
  endLine: 96,
  title: 'Expired session accepted',
  description: 'Validity is not checked.',
  evidence: 'expiresAt is never read before issuing',
  recommendation: '',
  blocking: true,
  confidence: null,
  ...change,
});

export const candidate = (
  change: Partial<ReportedFinding> = {},
  existingId: string | null = null,
): ReportedCandidate => {
  const r = reported(change);
  return { ...r, existingId, fingerprint: fingerprint(r, null) };
};

export const TREE = 'a'.repeat(40);
export const review = (change: Partial<ReviewResult> = {}): ReviewResult => ({
  schemaVersion: '1.0',
  verdict: 'CHANGES_REQUIRED',
  reviewedCommit: 'b'.repeat(40),
  reviewedContentHash: TREE,
  summary: '',
  findings: [],
  previousFindings: [],
  questions: [],
  ...change,
});
