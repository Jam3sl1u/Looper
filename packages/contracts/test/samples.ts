import type {
  AgentQuestion,
  ImplementationReport,
  RemediationPlan,
  ReviewResult,
} from '../src/index.js';

export const question = (): AgentQuestion => ({
  topicKey: 'keep-legacy-tokens',
  findingId: null,
  question: 'Should tokens without an expiry stay valid?',
  context: 'Version 1 clients store such tokens.',
  whyItMatters: 'Rejecting them signs those users out.',
  paths: ['src/auth/session.ts'],
  choices: [
    { id: 'keep', label: 'Keep them', consequence: 'They never expire.' },
    { id: 'reject', label: 'Reject them', consequence: 'Old clients sign in again.' },
  ],
  recommendedChoiceId: 'reject',
  blocking: true,
});

export const review = (): ReviewResult => ({
  schemaVersion: '1.0',
  verdict: 'CHANGES_REQUIRED',
  reviewedCommit: 'a'.repeat(40),
  reviewedContentHash: 'b'.repeat(40),
  summary: 'One defect.',
  findings: [
    {
      reporterId: 'REV-001',
      existingFindingId: null,
      severity: 'HIGH',
      category: 'CORRECTNESS',
      file: 'src/auth/session.ts',
      symbol: 'issueToken',
      startLine: 84,
      endLine: 96,
      title: 'Expired session accepted',
      description: 'Validity is not checked before a token is issued.',
      evidence: 'expiresAt is never read.',
      recommendation: 'Check it first.',
      blocking: true,
      confidence: 0.9,
    },
  ],
  previousFindings: [],
  questions: [question()],
});

export const plan = (): RemediationPlan => ({
  schemaVersion: '1.0',
  dispositions: [
    { findingId: 'F1', disposition: 'VALID', rationale: 'Reproduced.', duplicateOf: null },
  ],
  targets: [
    {
      findingIds: ['F1'],
      rootCause: 'Missing check.',
      changes: [{ path: 'src/auth/session.ts', intent: 'Reject expired sessions.' }],
      order: 0,
      constraints: [],
      regressionRisk: 'Low.',
      tests: ['Expired session is refused.'],
      acceptance: ['No token for an expired session.'],
    },
  ],
  questions: [],
});

export const implementation = (): ImplementationReport => ({
  schemaVersion: '1.0',
  outcome: 'DONE',
  addressed: [{ findingId: 'F1', summary: 'Added the check.' }],
  changedFiles: ['src/auth/session.ts'],
  testsAdded: ['test/auth/session.test.ts'],
  deviations: [],
  remaining: [],
  questions: [],
});
