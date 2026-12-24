import type { Clock } from '../ports/index.js';

export class TimeoutError extends Error {
  override readonly name = 'TimeoutError';
}

/**
 * Runs `fn` with a signal that is also aborted when the time is up. Waits for `fn` to end even
 * then, so that nothing keeps running unseen, and fails with a `TimeoutError`.
 */
export async function withTimeout<T>(
  clock: Clock,
  ms: number,
  signal: AbortSignal,
  what: string,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timer = new AbortController();
  const finished = new AbortController();
  const waiting = clock.sleep(ms, finished.signal).then(
    () => {
      timer.abort();
    },
    () => undefined,
  );
  try {
    const result = await fn(AbortSignal.any([signal, timer.signal]));
    if (!timer.signal.aborted) return result;
  } catch (error) {
    if (!timer.signal.aborted || signal.aborted) throw error;
  } finally {
    finished.abort();
    await waiting;
  }
  throw new TimeoutError(`${what} took longer than ${Math.round(ms / 1000)} seconds`);
}
