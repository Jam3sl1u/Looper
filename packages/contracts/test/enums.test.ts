import { describe, expect, it } from 'vitest';
import {
  compareSeverity,
  JobState,
  Severity,
  SUSPENDED_STATES,
  TERMINAL_STATES,
  WAITING_STATES,
  WORK_STATES,
} from '../src/index.js';

describe('job states', () => {
  it('puts every state in exactly one group', () => {
    const grouped = [...WORK_STATES, ...WAITING_STATES, ...TERMINAL_STATES];
    expect(new Set(grouped).size).toBe(grouped.length);
    expect([...grouped].sort()).toEqual([...JobState.options].sort());
    expect(JobState.options).toHaveLength(21);
  });

  it('suspends every waiting state except the queue and a finished review', () => {
    expect(
      WAITING_STATES.filter((s) => !(SUSPENDED_STATES as readonly string[]).includes(s)),
    ).toEqual(['QUEUED', 'READY_TO_MERGE']);
  });
});

describe('compareSeverity', () => {
  it('orders from least to most severe', () => {
    expect([...Severity.options].sort(compareSeverity)).toEqual([
      'INFO',
      'LOW',
      'MEDIUM',
      'HIGH',
      'CRITICAL',
    ]);
    expect(compareSeverity('HIGH', 'HIGH')).toBe(0);
  });
});
