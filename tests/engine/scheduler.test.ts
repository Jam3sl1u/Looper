import {
  createEngineWith,
  type EngineDeps,
  EngineError,
  type JobRecord,
  type RunContext,
  type StageHandler,
  StageStop,
} from '@reviewloop/core';
import type { Storage } from '@reviewloop/storage';
import { describe, expect, it } from 'vitest';
import { beginAttempt } from '../../packages/core/src/engine/attempts.js';
import { commit } from '../../packages/core/src/engine/commit.js';
import { settle, until } from '../support/clock.js';
import { makeConfig, makeRequest, makeWorld, type World } from '../support/engine/setup.js';

const PINS = {
  sourceCommit: 'a'.repeat(40),
  baseCommit: 'b'.repeat(40),
  mergeBase: 'b'.repeat(40),
};
const initialized = { type: 'JOB_INITIALIZED', pins: PINS, disclosureAccepted: true } as const;
const blocked = { type: 'STOP_RULE_HIT', reason: 'SETUP_FAILED', detail: 'end of test' } as const;

/** Unused parts throw, so a test notices when the engine touches them. */
const notUsed = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error('not part of this test');
    },
  },
);

/** An engine whose only stage is INITIALIZING. */
function makeEngine(
  world: World,
  storage: Storage,
  initialize: StageHandler,
  deps: Partial<EngineDeps> = {},
) {
  return createEngineWith(
    {
      store: storage,
      workspace: notUsed as EngineDeps['workspace'],
      checks: notUsed as EngineDeps['checks'],
      providers: {},
      prompts: notUsed as EngineDeps['prompts'],
      redactor: notUsed as EngineDeps['redactor'],
      clock: world.clock,
      ids: world.ids,
      engineId: 'engine-1',
      maxConcurrentJobs: 1,
      ...deps,
    },
    {
      INITIALIZING: initialize,
      AUTHENTICATING: (context) => {
        const { id } = beginAttempt(context, 'AUTHENTICATING');
        commit(context, 'AUTHENTICATING', blocked, {
          attempt: { id, result: { status: 'FAILED' } },
        });
        return Promise.resolve();
      },
    },
  );
}

const finish = (context: RunContext): Promise<void> => {
  const { id } = beginAttempt(context, 'INITIALIZING');
  commit(context, 'INITIALIZING', initialized, {
    attempt: { id, result: { status: 'SUCCEEDED' } },
  });
  return Promise.resolve();
};
const never = new AbortController().signal;

function start() {
  const world = makeWorld();
  const storage = world.open();
  return { world, storage, request: makeRequest(storage, world) };
}
const typesOf = (storage: Storage, job: JobRecord) =>
  storage.events.listAfter({ seq: 0, jobId: job.id, limit: 100 }).map((e) => e.type);

describe('start', () => {
  const codeOf = (run: () => unknown) => {
    try {
      run();
      return 'no error';
    } catch (error) {
      if (error instanceof EngineError) return error.code;
      throw error;
    }
  };

  it('freezes configuration, prompts and limits', () => {
    const { world, storage, request } = start();
    const job = makeEngine(world, storage, finish).start(request);
    expect(job).toMatchObject({
      state: 'QUEUED',
      limits: { maxIterations: 5, maxFinalReviews: 2 },
    });
    expect(storage.jobConfigs.get(job.configHash)?.json).toBe(request.config.json);
    for (const { name, sha256, content } of request.config.prompts) {
      expect(storage.promptVersions.find(name, sha256)?.content).toBe(content);
    }
    expect(typesOf(storage, job)).toEqual(['JOB_CREATED']);
  });

  it('refuses without consent, repository, valid configuration or prompt texts', () => {
    const { world, storage, request } = start();
    const engine = makeEngine(world, storage, finish);
    const silent = world.ids.next('repository');
    storage.repositories.insert({
      id: silent,
      rootPath: '/x',
      gitCommonDir: '/x/.git',
      createdAt: 1,
    });
    const { config } = request;
    expect(codeOf(() => engine.start({ ...request, repositoryId: silent }))).toBe(
      'DISCLOSURE_REQUIRED',
    );
    expect(
      codeOf(() => engine.start({ ...request, repositoryId: world.ids.next('repository') })),
    ).toBe('NOT_FOUND');
    expect(codeOf(() => engine.start({ ...request, config: { ...config, json: '{}' } }))).toBe(
      'INVALID_CONFIG',
    );
    expect(codeOf(() => engine.start({ ...request, config: { ...config, prompts: [] } }))).toBe(
      'INVALID_CONFIG',
    );
    expect(storage.jobs.list({ limit: 9 })).toEqual([]);
  });

  it('cancels the job that it replaces', () => {
    const { world, storage, request } = start();
    const engine = makeEngine(world, storage, finish);
    const old = engine.start(request);
    const next = engine.start({ ...request, supersedesJobId: old.id });
    expect(storage.jobs.get(old.id)).toMatchObject({ state: 'CANCELLED' });
    expect(storage.jobs.get(old.id)?.finishedAt).not.toBeNull();
    expect(next.supersedesJobId).toBe(old.id);
    expect(codeOf(() => engine.start({ ...request, supersedesJobId: old.id }))).toBe(
      'ILLEGAL_TRANSITION',
    );
    const foreign = {
      ...makeRequest(storage, world, { rootPath: '/other' }),
      supersedesJobId: next.id,
    };
    expect(codeOf(() => engine.start(foreign))).toBe('NOT_FOUND');
  });
});

describe('commit', () => {
  it('writes job, attempt, event and notification together', async () => {
    const { world, storage, request } = start();
    const engine = makeEngine(world, storage, finish);
    const { id } = engine.start(request);
    await engine.run(never, { untilIdle: true });
    const job = storage.jobs.get(id);
    expect(job).toMatchObject({
      state: 'BLOCKED',
      resumeState: 'AUTHENTICATING',
      reasonCode: 'SETUP_FAILED',
      ...PINS,
    });
    const events = storage.events.listAfter({ seq: 0, jobId: id, limit: 9 });
    expect(events.map((e) => [e.type, e.payload['transition']])).toEqual([
      ['JOB_CREATED', undefined],
      ['JOB_CLAIMED', 'T01'],
      ['JOB_INITIALIZED', 'T02'],
      ['STOP_RULE_HIT', 'T28'],
    ]);
    expect(storage.attempts.listByJob(id).map((a) => a.status)).toEqual(['SUCCEEDED', 'FAILED']);
    expect(storage.outbox.claimDue(world.clock.now(), 9)).toMatchObject([
      { kind: 'BLOCKED', dedupeKey: `${id}:4`, payload: { reasonCode: 'SETUP_FAILED' } },
    ]);
  });

  it('writes nothing when any part fails', async () => {
    const { world, storage, request } = start();
    const engine = makeEngine(world, storage, (context) => {
      const { id } = beginAttempt(context, 'INITIALIZING');
      commit(context, 'INITIALIZING', initialized, {
        attempt: { id, result: { status: 'SUCCEEDED' } },
        write: (job) => {
          storage.repositories.acceptNoChecks(job.repositoryId, 7);
          throw new Error('disk full');
        },
      });
      return Promise.resolve();
    });
    const { id } = engine.start(request);
    await engine.run(never, { untilIdle: true });
    expect(storage.repositories.get(request.repositoryId)?.noChecksAcceptedAt).toBeNull();
    expect(storage.jobs.get(id)).toMatchObject({ state: 'FAILED', reasonDetail: 'disk full' });
    expect(storage.attempts.listByJob(id)).toMatchObject([
      { status: 'FAILED', errorCode: 'Error' },
    ]);
  });

  it('turns a stage stop into its reason', async () => {
    const { world, storage, request } = start();
    const engine = makeEngine(world, storage, () =>
      Promise.reject(new StageStop('CHECKS_NOT_CONFIGURED', 'none')),
    );
    const { id } = engine.start(request);
    await engine.run(never, { untilIdle: true });
    expect(storage.jobs.get(id)).toMatchObject({
      state: 'BLOCKED',
      reasonCode: 'CHECKS_NOT_CONFIGURED',
      reasonDetail: 'none',
    });
  });

  it('fails the engine when a stage claims to be done but changed nothing', async () => {
    const { world, storage, request } = start();
    const engine = makeEngine(world, storage, () => Promise.resolve());
    engine.start(request);
    await expect(engine.run(never, { untilIdle: true })).rejects.toThrow('changed nothing');
  });
});

describe('scheduling', () => {
  it('runs queued jobs oldest first, one at a time, and started ones before them', async () => {
    const { world, storage, request } = start();
    const order: string[] = [];
    let atOnce = 0;
    const engine = makeEngine(world, storage, async (context) => {
      order.push(context.jobId);
      atOnce += 1;
      expect(atOnce).toBe(1);
      await settle();
      atOnce -= 1;
      return finish(context);
    });
    const jobs = [1, 2, 3].map((n) => {
      world.clock.advance(1);
      return engine.start({ ...request, sourceRef: `f${n}` });
    });
    const [a, b, c] = jobs.map((j) => j.id);
    if (!c) throw new Error('three jobs');
    storage.jobs.update(c, 1, { state: 'INITIALIZING' }, 1);
    await engine.run(never, { untilIdle: true });
    expect(order).toEqual([c, a, b]);
  });

  it('runs jobs of different repositories at once, but never two of the same', async () => {
    const { world, storage, request } = start();
    const other = makeRequest(storage, world, { rootPath: '/other' });
    const active = new Set<string>();
    let most = 0;
    const engine = makeEngine(
      world,
      storage,
      async (context) => {
        const { repositoryId } = storage.jobs.get(context.jobId) ?? request;
        expect(active.has(repositoryId)).toBe(false);
        active.add(repositoryId);
        most = Math.max(most, active.size);
        await settle();
        active.delete(repositoryId);
        return finish(context);
      },
      { maxConcurrentJobs: 3 },
    );
    for (const r of [request, request, other]) engine.start(r);
    await engine.run(never, { untilIdle: true });
    expect(most).toBe(2);
    expect(storage.jobs.list({ states: ['BLOCKED'], limit: 9 })).toHaveLength(3);
  });

  it('picks up a job that is started while it waits, and refuses to run twice', async () => {
    const { world, storage, request } = start();
    const engine = makeEngine(world, storage, finish);
    const controller = new AbortController();
    const running = engine.run(controller.signal);
    await expect(engine.run(never)).rejects.toThrow('already runs');
    await settle();
    const { id } = engine.start(request);
    await until(() => storage.jobs.get(id)?.state === 'BLOCKED');
    controller.abort();
    await running;
  });
});

describe('leases', () => {
  /** A stage that waits until it is stopped, like an agent that takes long. */
  const wait: StageHandler = async (context) => {
    beginAttempt(context, 'INITIALIZING');
    await context.clock.sleep(1e9, context.signal);
  };

  it('are renewed while a stage runs, and released afterwards', async () => {
    const { world, storage, request } = start();
    const engine = makeEngine(world, storage, wait);
    const { id } = engine.start(request);
    const controller = new AbortController();
    const running = engine.run(controller.signal);
    await until(() => storage.attempts.active(id) !== undefined);
    await world.clock.pass(300_000);
    const take = () =>
      storage.leases.acquire({
        resource: `job:${id}`,
        holder: 'other',
        jobId: null,
        now: world.clock.now(),
        ttlMs: 1,
      });
    expect(take()).toBeUndefined();
    controller.abort();
    await running;
    expect(take()).toBeDefined();
    // The job stays where it was, for the next start.
    expect(storage.jobs.get(id)?.state).toBe('INITIALIZING');
  });

  it('that were lost stop the run, which then writes nothing', async () => {
    const { world, storage, request } = start();
    let aborted = false;
    let tries = 0;
    const engine = makeEngine(world, storage, async (context) => {
      tries += 1;
      if (tries > 1) return finish(context);
      const { id } = beginAttempt(context, 'INITIALIZING');
      await context.clock.sleep(1e9, context.signal).catch(() => (aborted = true));
      // A stage that ignores the signal must still not be able to commit.
      commit(context, 'INITIALIZING', initialized, {
        attempt: { id, result: { status: 'SUCCEEDED' } },
      });
    });
    const { id } = engine.start(request);
    const running = engine.run(never, { untilIdle: true });
    await until(() => storage.attempts.active(id) !== undefined);
    // As after the computer slept: the lease ran out before it could be renewed.
    world.clock.advance(3_600_000);
    await running;
    expect(aborted).toBe(true);
    expect(tries).toBe(2);
    expect(storage.attempts.listByJob(id).map((a) => a.status)).toEqual([
      'INTERRUPTED',
      'SUCCEEDED',
      'FAILED',
    ]);
  });

  it('of an engine that died keep others away until they expire', async () => {
    const { world, storage, request } = start();
    const { id } = makeEngine(world, storage, finish).start(request);
    storage.leases.acquire({
      resource: `job:${id}`,
      holder: 'dead engine',
      jobId: null,
      now: world.clock.now(),
      ttlMs: 60_000,
    });
    const engine = makeEngine(world, storage, finish);
    const running = engine.run(never, { untilIdle: true });
    await world.clock.pass(50_000);
    expect(storage.jobs.get(id)?.state).toBe('QUEUED');
    await world.clock.pass(20_000);
    await running;
    expect(storage.jobs.get(id)?.state).toBe('BLOCKED');
  });
});

it('can work on one job only, and leaves older ones alone', async () => {
  const { world, storage, request } = start();
  const engine = makeEngine(world, storage, finish);
  const [older, wanted] = [engine.start(request), engine.start(request)];
  await engine.run(never, { untilIdle: true, jobId: wanted.id });
  expect(storage.jobs.get(older.id)?.state).toBe('QUEUED');
  expect(storage.jobs.get(wanted.id)?.state).toBe('BLOCKED');
});

it('uses the settings that the job was started with', async () => {
  const { world, storage, request } = start();
  let seen: number | undefined;
  const engine = makeEngine(world, storage, (context) => {
    seen = context.config.workflow.maxIterations;
    return finish(context);
  });
  engine.start({ ...request, config: makeConfig('workflow: { maxIterations: 3 }') });
  await engine.run(never, { untilIdle: true });
  expect(seen).toBe(3);
});
