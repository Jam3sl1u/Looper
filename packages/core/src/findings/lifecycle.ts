import type { FindingStatus } from '@reviewloop/contracts';

/** Section 9 of the technical design. A test compares the two. */
export const FINDING_TRANSITIONS: Readonly<Record<FindingStatus, readonly FindingStatus[]>> = {
  OPEN: ['VALIDATED', 'RESOLVED', 'REJECTED', 'DEFERRED', 'NEEDS_INPUT'],
  VALIDATED: ['IN_PROGRESS', 'RESOLVED', 'REJECTED', 'NEEDS_INPUT'],
  IN_PROGRESS: ['RESOLVED', 'VALIDATED'],
  RESOLVED: ['VERIFIED', 'REOPENED'],
  VERIFIED: ['REOPENED'],
  REJECTED: ['REOPENED'],
  DEFERRED: ['REOPENED'],
  REOPENED: ['VALIDATED', 'RESOLVED', 'REJECTED', 'DEFERRED', 'NEEDS_INPUT'],
  NEEDS_INPUT: ['VALIDATED', 'RESOLVED', 'REJECTED', 'DEFERRED'],
};

const CLOSED: readonly FindingStatus[] = ['VERIFIED', 'REJECTED', 'DEFERRED'];

/** Nothing more has to happen. The gate needs this for every blocking finding. */
export const isClosed = (status: FindingStatus): boolean => CLOSED.includes(status);

/** Staying in a status is allowed: it records a note. */
export const canMove = (from: FindingStatus, to: FindingStatus): boolean =>
  from === to || FINDING_TRANSITIONS[from].includes(to);
