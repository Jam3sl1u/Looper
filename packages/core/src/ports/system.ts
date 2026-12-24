import type { Id, IdKind } from '@reviewloop/contracts';

export interface Clock {
  now(): number;
  /** Rejects with the signal's reason when it is aborted. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface IdSource {
  /** A new ID that sorts after every earlier one, also within one millisecond. */
  next<K extends IdKind>(kind: K): Id<K>;
}
