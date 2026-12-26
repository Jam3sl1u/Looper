import { ID_PREFIXES } from '@reviewloop/contracts';
import type { Clock, IdSource } from '@reviewloop/core/ports';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

/** The longest time that a timer of Node.js can take. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export const systemClock = {
  now: Date.now,
  async sleep(ms: number, signal: AbortSignal): Promise<void> {
    const until = performance.now() + ms;
    for (let left = ms; left > 0; left = until - performance.now()) {
      await sleep(Math.min(left, MAX_TIMER_MS), undefined, { signal });
    }
    signal.throwIfAborted();
  },
} satisfies Clock;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RANDOM_BITS = 80n;

/** ULIDs: time first, then random bits. Within a millisecond the last one is counted up. */
export function createIdSource(now: () => number = Date.now): IdSource {
  let last = 0n;
  return {
    next(kind) {
      const fresh = (BigInt(now()) << RANDOM_BITS) | BigInt(`0x${randomBytes(10).toString('hex')}`);
      // Also when the clock was set back.
      last = fresh >> RANDOM_BITS > last >> RANDOM_BITS ? fresh : last + 1n;
      let ulid = '';
      for (let rest = last; ulid.length < 26; rest >>= 5n) {
        ulid = CROCKFORD.charAt(Number(rest & 31n)) + ulid;
      }
      return `${ID_PREFIXES[kind]}_${ulid}`;
    },
  };
}
