import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AnswerRequest,
  ApplyRequest,
  ApprovalDecisionRequest,
  page,
  ProviderHealth,
  ResumeRequest,
  StartJobRequest,
} from '../src/index.js';

const ok = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

describe('StartJobRequest', () => {
  it('needs only a repository and a base', () => {
    expect(ok(StartJobRequest, { repoPath: '/home/me/app', base: 'main' })).toBe(true);
  });
  it.each(['.', 'app', '~/app', '', '/a\0b'])('rejects the path %j', (repoPath) => {
    expect(ok(StartJobRequest, { repoPath, base: 'main' })).toBe(false);
  });
});

describe('ApplyRequest', () => {
  const request = {
    mode: 'fast-forward',
    targetRef: 'refs/heads/feature',
    expectedTargetCommit: 'a'.repeat(40),
    confirm: true,
  };
  it('needs explicit confirmation and a full commit name', () => {
    expect(ok(ApplyRequest, request)).toBe(true);
    expect(ok(ApplyRequest, { ...request, confirm: false })).toBe(false);
    expect(ok(ApplyRequest, { ...request, confirm: undefined })).toBe(false);
    expect(ok(ApplyRequest, { ...request, expectedTargetCommit: 'main' })).toBe(false);
  });
});

it('needs a choice or a text in an answer', () => {
  expect(ok(AnswerRequest, { choiceId: 'keep' })).toBe(true);
  expect(ok(AnswerRequest, { text: 'Keep them' })).toBe(true);
  expect(ok(AnswerRequest, {})).toBe(false);
  expect(ok(AnswerRequest, { text: '' })).toBe(false);
});

it('ties an approval to the subject the user saw', () => {
  expect(ok(ApprovalDecisionRequest, { decision: 'GRANT', subjectHash: 'c'.repeat(64) })).toBe(
    true,
  );
  expect(ok(ApprovalDecisionRequest, { decision: 'GRANT' })).toBe(false);
});

it('accepts only known remedies', () => {
  expect(ok(ResumeRequest, {})).toBe(true);
  expect(ok(ResumeRequest, { remedy: { kind: 'ALLOW_OVERAGE' } })).toBe(true);
  expect(
    ok(ResumeRequest, { remedy: { kind: 'RAISE_LIMIT', limit: 'maxIterations', value: 8 } }),
  ).toBe(true);
  expect(ok(ResumeRequest, { remedy: { kind: 'RAISE_LIMIT', limit: 'sandbox', value: 8 } })).toBe(
    false,
  );
  expect(ok(ResumeRequest, { remedy: { kind: 'IGNORE' } })).toBe(false);
});

it('describes one page of a list', () => {
  const Names = page(z.string());
  expect(ok(Names, { items: ['a'], nextCursor: null })).toBe(true);
  expect(ok(Names, { items: [1], nextCursor: null })).toBe(false);
});

it('has no place for account details in provider health', () => {
  const health = {
    provider: 'claude',
    installed: true,
    version: '1.0.0',
    login: 'LOGGED_IN',
    billingMode: 'subscription',
    models: null,
    capabilities: {
      structuredOutput: true,
      resume: true,
      approvalCallback: true,
      reportsServedModel: true,
      reportsRateLimitReset: true,
      reportsUsage: true,
    },
    problems: [],
    checkedAt: 0,
  };
  expect(ok(ProviderHealth, health)).toBe(true);
  expect(ok(ProviderHealth, { ...health, email: 'someone@example.com' })).toBe(false);
});
