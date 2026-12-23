import { describe, expect, it } from 'vitest';
import {
  agentOutputSchemas,
  ImplementationReport,
  RemediationPlan,
  ReviewResult,
} from '../src/index.js';
import { implementation, plan, question, review } from './samples.js';

const reports = [
  ['review', ReviewResult, review],
  ['plan', RemediationPlan, plan],
  ['implementation', ImplementationReport, implementation],
] as const;

describe.each(reports)('%s report', (name, schema, sample) => {
  it('accepts a valid sample unchanged', () => {
    expect(schema.parse(sample())).toEqual(sample());
  });

  it('requires every field', () => {
    for (const key of Object.keys(sample())) {
      const incomplete = Object.fromEntries(Object.entries(sample()).filter(([k]) => k !== key));
      expect(schema.safeParse(incomplete).success, key).toBe(false);
    }
  });

  it('rejects unknown fields and other versions', () => {
    expect(schema.safeParse({ ...sample(), extra: 1 }).success).toBe(false);
    expect(schema.safeParse({ ...sample(), schemaVersion: '2.0' }).success).toBe(false);
  });

  it('limits the number of questions', () => {
    const questions = Array.from({ length: 11 }, question);
    expect(schema.safeParse({ ...sample(), questions }).success).toBe(false);
  });

  it('has a JSON Schema in which every object is closed and every field required', () => {
    let objects = 0;
    const walk = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return;
      const { type, properties, required, additionalProperties } = node as Record<string, unknown>;
      if (type === 'object') {
        objects += 1;
        expect(additionalProperties).toBe(false);
        expect(required).toEqual(Object.keys(properties as object));
      }
      Object.values(node).forEach(walk);
    };
    walk(agentOutputSchemas[name]);
    expect(objects).toBeGreaterThan(2);
  });

  it('keeps its JSON Schema stable', async () => {
    await expect(JSON.stringify(agentOutputSchemas[name], null, 2)).toMatchFileSnapshot(
      `__snapshots__/${name}.schema.json`,
    );
  });
});

describe('malformed content', () => {
  const [finding] = review().findings;
  it.each([
    ['unknown severity', { severity: 'SEVERE' }],
    ['line zero', { startLine: 0 }],
    ['fractional line', { endLine: 1.5 }],
    ['empty title', { title: '' }],
    ['missing evidence', { evidence: '' }],
    ['long title', { title: 'x'.repeat(201) }],
    ['confidence above one', { confidence: 1.1 }],
    ['text for a flag', { blocking: 'yes' }],
  ])('rejects a finding with %s', (_name, change) => {
    expect(ReviewResult.safeParse(review()).success).toBe(true);
    expect(
      ReviewResult.safeParse({ ...review(), findings: [{ ...finding, ...change }] }).success,
    ).toBe(false);
  });

  it('rejects more than 100 findings', () => {
    expect(
      ReviewResult.safeParse({ ...review(), findings: Array(101).fill(finding) }).success,
    ).toBe(false);
  });

  it('rejects a plan target without a change or an acceptance criterion', () => {
    const [target] = plan().targets;
    for (const change of [{ changes: [] }, { acceptance: [] }, { findingIds: [] }]) {
      expect(
        RemediationPlan.safeParse({ ...plan(), targets: [{ ...target, ...change }] }).success,
      ).toBe(false);
    }
  });

  it.each(['Has Spaces', 'ab', 'x'.repeat(65), '../up'])('rejects topic key %j', (topicKey) => {
    const questions = [{ ...question(), topicKey }];
    expect(ReviewResult.safeParse({ ...review(), questions }).success).toBe(false);
  });
});
