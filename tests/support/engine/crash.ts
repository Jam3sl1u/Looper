import type { EngineDeps } from '@reviewloop/core';

export class Crash extends Error {
  override readonly name = 'Crash';
}
/** Which call to end at: the n-th one that has an effect, or that has this name, counted from 1. */
export interface CrashPoint {
  readonly nth: number;
  readonly name?: string;
  readonly when: 'before' | 'after';
}

/**
 * Ends an engine at an exact point, as if its process was killed. Every write transaction and every
 * call to Git, a check or a provider is a point. After it, nothing the engine does has an effect.
 */
export function createCrash(point?: CrashPoint, end: () => void = () => undefined) {
  const calls: string[] = [];
  let dead = false;
  let inTx = false;
  const assertAlive = (): void => {
    if (dead) throw new Crash('the engine is dead');
  };
  const die = (): never => {
    dead = true;
    end();
    throw new Crash(`crash ${point?.when ?? ''} ${calls.at(-1) ?? ''}`);
  };
  /** Counts a call. Returns whether to crash after it. */
  const enter = (name: string): boolean => {
    assertAlive();
    calls.push(name);
    const passed = calls.filter((call) => call === (point?.name ?? call)).length;
    if (passed !== point?.nth || name !== (point.name ?? name)) return false;
    return point.when === 'before' ? die() : true;
  };

  /** Every method of an object becomes a point. */
  function wrap<T extends object>(name: string, target: T, only: readonly string[]): T {
    return new Proxy(target, {
      get(_, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        if (!only.includes(String(key))) return method.bind(target);
        return async (...args: unknown[]) => {
          const last = enter(`${name}.${String(key)}`);
          const result = await method.apply(target, args);
          assertAlive();
          return last ? die() : result;
        };
      },
    });
  }

  const wrapStore = (store: EngineDeps['store']): EngineDeps['store'] =>
    new Proxy(store, {
      get(_, key) {
        assertAlive();
        if (key !== 'tx') return Reflect.get(store, key, store) as unknown;
        return <R>(fn: () => R): R => {
          if (inTx) return store.tx(fn);
          const last = enter('tx');
          inTx = true;
          try {
            const result = store.tx(fn);
            return last ? die() : result;
          } finally {
            inTx = false;
          }
        };
      },
    });

  return {
    /** Names of the points passed so far. */
    calls,
    wrap: (deps: EngineDeps): EngineDeps => ({
      ...deps,
      store: wrapStore(deps.store),
      workspace: wrap('git', deps.workspace, [
        'resolvePins',
        'currentRefs',
        'prepare',
        'snapshot',
        'changes',
        'diff',
        'checkpoint',
        'discardChanges',
        'reset',
      ]),
      checks: wrap('checks', deps.checks, ['run']),
      providers: Object.fromEntries(
        Object.entries(deps.providers).map(([name, adapter]) => [
          name,
          wrap('provider', adapter, ['checkHealth', 'run']),
        ]),
      ),
    }),
  };
}
