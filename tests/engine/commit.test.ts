import { createEngineWith, type RunContext, type StageHandler } from '@reviewloop/core';
import type { EngineDeps } from '@reviewloop/core';
import { expect, it } from 'vitest';
import { beginAttempt } from '../../packages/core/src/engine/attempts.js';
import { commit, stopEvent } from '../../packages/core/src/engine/commit.js';
import { makeRequest, makeWorld } from '../support/engine/setup.js';

// Each guard of a commit alone, in cases where no other one would notice.

/** Runs one stage in which `meddle` happens just before the result is committed. */
async function commitAfter(meddle: (context: RunContext, attemptId: string) => void) {
  const world = makeWorld();
  const storage = world.open();
  let problem: unknown;
  const handler: StageHandler = (context) => {
    const { id } = beginAttempt(context, 'INITIALIZING');
    meddle(context, id);
    // The stop signal has not arrived.
    expect(context.signal.aborted).toBe(false);
    try {
      commit(context, 'INITIALIZING', stopEvent('SETUP_FAILED', 'the result'), {
        attempt: { id, result: { status: 'SUCCEEDED' } },
      });
    } catch (error) {
      problem = error;
    }
    controller.abort();
    return Promise.resolve();
  };
  const controller = new AbortController();
  const unused = {} as never;
  const deps: EngineDeps = {
    store: storage,
    workspace: unused,
    checks: unused,
    providers: {},
    prompts: unused,
    redactor: unused,
    clock: world.clock,
    ids: world.ids,
    engineId: 'e1',
    maxConcurrentJobs: 1,
  };
  const engine = createEngineWith(deps, { INITIALIZING: handler });
  const { id } = engine.start(makeRequest(storage, world));
  await engine.run(controller.signal).catch(() => undefined);
  return { problem, state: storage.jobs.get(id)?.state };
}

it('commits when nothing happened', async () => {
  expect(await commitAfter(() => undefined)).toEqual({ problem: undefined, state: 'BLOCKED' });
});

it('refuses the result of an attempt that is over, although the job is in the same state', async () => {
  const { problem, state } = await commitAfter(({ store, clock }, attemptId) => {
    store.tx(() => store.attempts.finish(attemptId, { status: 'CANCELLED' }, clock.now()));
  });
  expect(problem).toMatchObject({ name: 'Superseded', message: 'the attempt is not active' });
  expect(state).toBe('INITIALIZING');
});

it('refuses a result under a lease that someone else has taken', async () => {
  const { problem, state } = await commitAfter(({ store, clock, jobId, leases }) => {
    store.tx(() => {
      const [first] = leases();
      if (!first) throw new Error('the run holds leases');
      store.leases.release(first);
      const taken = store.leases.acquire({
        resource: first.resource,
        holder: 'other',
        jobId,
        now: clock.now(),
        ttlMs: 60_000,
      });
      expect(taken).toBeDefined();
    });
  });
  expect(problem).toMatchObject({ code: 'LEASE_LOST' });
  expect(state).toBe('INITIALIZING');
});
