import { describe, expect, it } from 'vitest';
import { EventEnvelope, TransitionEvent } from '../src/index.js';
import { section } from './design-doc.js';

const id = '01JFQ3Z8W5N4T6V7X9Y0ABCDEF';
const event = {
  schemaVersion: '1.0',
  seq: 12,
  jobId: `job_${id}`,
  jobSeq: 3,
  type: 'PLAN_ACCEPTED',
  attemptId: `att_${id}`,
  at: 1_766_500_000_000,
  payload: { targets: 1 },
};

it('names the same triggers as transitions T01 to T32', () => {
  const rows = [
    ...section('## 2. Transitions', '### Block reasons').matchAll(
      /^\| (T\d\d) \| .+? \| (`.+?`) \|/gm,
    ),
  ];
  expect(rows).toHaveLength(32);
  const documented = rows.flatMap((row) =>
    [...(row[2] ?? '').matchAll(/`([A-Z_]+)`/g)].map((m) => m[1]),
  );
  expect([...new Set(documented)].sort()).toEqual([...TransitionEvent.options].sort());
});

describe('EventEnvelope', () => {
  it('accepts a known and an unknown event type', () => {
    expect(EventEnvelope.parse(event)).toEqual(event);
    expect(EventEnvelope.safeParse({ ...event, type: 'ADDED_LATER' }).success).toBe(true);
  });

  it.each([{ seq: 0 }, { jobSeq: 0 }, { at: -1 }, { jobId: event.attemptId }, { payload: [] }])(
    'rejects %j',
    (change) => {
      expect(EventEnvelope.safeParse({ ...event, ...change }).success).toBe(false);
    },
  );
});
