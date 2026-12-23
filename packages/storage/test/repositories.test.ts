import { createHash } from 'node:crypto';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, onTestFinished } from 'vitest';
import { SequentialIds } from '../../../tests/support/ids.js';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import type { NewJob } from '@reviewloop/core/ports';
import type { Storage } from '../src/index.js';
import { codeOf, openTestStorage } from './helpers.js';

const TREE = 'a'.repeat(40);
const CONFIG = '{"config":{}}';
const CONFIG_HASH = createHash('sha256').update(CONFIG).digest('hex');

function setup() {
  const dataDir = makeTmpDir();
  const storage = openTestStorage(dataDir);
  const { next } = new SequentialIds();
  const repositoryId = next('repository');
  storage.repositories.insert({
    id: repositoryId,
    rootPath: '/src/app',
    gitCommonDir: '/src/app/.git',
    createdAt: 1,
  });
  storage.jobConfigs.put({ hash: CONFIG_HASH, profile: 'standard', json: CONFIG, createdAt: 1 });
  const newJob = (change: Partial<NewJob> = {}): NewJob => ({
    id: next('job'),
    repositoryId,
    configHash: CONFIG_HASH,
    sourceRef: 'refs/heads/feature',
    baseRef: 'refs/heads/main',
    limits: { maxIterations: 5 },
    createdAt: 10,
    ...change,
  });
  return {
    storage,
    next,
    repositoryId,
    newJob,
    job: storage.jobs.insert(newJob()),
    dataDir,
    /** A second connection, as another process would have. */
    other: () => openTestStorage(dataDir),
    /** Direct access, to create damage that the API would not allow. */
    sql: (text: string) => {
      const db = new Database(join(dataDir, 'reviewloop.db'));
      onTestFinished(() => {
        db.close();
      });
      return db.prepare(text).run();
    },
  };
}

const event = (jobId: `job_${string}`, type = 'JOB_CLAIMED') => ({
  jobId,
  type,
  attemptId: null,
  payload: { n: 1 },
  at: 20,
});
const append = (storage: Storage, jobId: `job_${string}`, type?: string) =>
  storage.tx(() => storage.events.append(event(jobId, type)));

describe('jobs', () => {
  it('start in the queue and are found again after reopening', () => {
    const { job, other } = setup();
    expect(job).toMatchObject({
      state: 'QUEUED',
      version: 1,
      limits: { maxIterations: 5 },
      sourceCommit: null,
      supersedesJobId: null,
    });
    expect(other().jobs.get(job.id)).toEqual(job);
  });

  it('change only the given fields, and null clears one', () => {
    const { storage, job } = setup();
    const paused = storage.jobs.update(
      job.id,
      1,
      { state: 'PAUSED', resumeState: 'QUEUED', reasonDetail: 'lunch' },
      30,
    );
    expect(paused).toEqual({
      ...job,
      state: 'PAUSED',
      resumeState: 'QUEUED',
      reasonDetail: 'lunch',
      version: 2,
      updatedAt: 30,
    });
    const limits = { maxIterations: 9 };
    expect(storage.jobs.update(job.id, 2, { reasonDetail: null, limits }, 31)).toEqual({
      ...paused,
      reasonDetail: null,
      limits,
      version: 3,
      updatedAt: 31,
    });
  });

  it('refuse an update based on an old version, also from another connection', () => {
    const { storage, job, other, next } = setup();
    other().jobs.update(job.id, 1, { state: 'INITIALIZING' }, 30);
    expect(codeOf(() => storage.jobs.update(job.id, 1, { state: 'CANCELLED' }, 31))).toBe(
      'VERSION_CONFLICT',
    );
    expect(storage.jobs.get(job.id)?.state).toBe('INITIALIZING');
    expect(codeOf(() => storage.jobs.update(next('job'), 1, {}, 31))).toBe('NOT_FOUND');
  });

  it('cannot wait without knowing where to resume', () => {
    const { storage, job } = setup();
    for (const state of ['PAUSED', 'BLOCKED', 'STALE', 'AWAITING_HUMAN_INPUT'] as const) {
      expect(() => storage.jobs.update(job.id, 1, { state }, 30), state).toThrow(/CHECK/);
    }
  });

  it('ignore unknown fields in a patch', () => {
    const { storage, job } = setup();
    const patch = { state: 'CANCELLED', 'id = id; --': 1, version: 99 } as const;
    expect(storage.jobs.update(job.id, 1, patch, 30)).toMatchObject({ id: job.id, version: 2 });
  });

  it('are listed newest first, with filters and pages', () => {
    const { storage, job, newJob, next } = setup();
    const second = storage.jobs.insert(newJob({ createdAt: 20 }));
    const third = storage.jobs.insert(newJob({ createdAt: 20 }));
    storage.jobs.update(second.id, 1, { state: 'CANCELLED' }, 30);
    const list = (filter: object) =>
      storage.jobs.list({ limit: 10, ...filter }).map((found) => found.id);
    expect(list({})).toEqual([third.id, second.id, job.id]);
    expect(list({ limit: 1 })).toEqual([third.id]);
    expect(list({ before: third.id })).toEqual([second.id, job.id]);
    expect(list({ states: ['QUEUED'] })).toEqual([third.id, job.id]);
    expect(list({ states: [] })).toEqual([]);
    expect(list({ repositoryId: next('repository') })).toEqual([]);
  });

  it('need an existing repository and configuration', () => {
    const { storage, newJob, next } = setup();
    expect(() => storage.jobs.insert(newJob({ repositoryId: next('repository') }))).toThrow(
      /FOREIGN KEY/,
    );
    expect(() => storage.jobs.insert(newJob({ configHash: 'f'.repeat(64) }))).toThrow(
      /FOREIGN KEY/,
    );
  });

  it('report damaged rows instead of returning them', () => {
    const { storage, job, sql } = setup();
    sql(`UPDATE jobs SET limits_json = '{broken'`);
    expect(codeOf(() => storage.jobs.get(job.id))).toBe('ROW_INVALID');
    sql(`UPDATE jobs SET limits_json = '{}', source_commit = 'HEAD'`);
    expect(codeOf(() => storage.jobs.get(job.id))).toBe('ROW_INVALID');
  });
});

describe('transactions', () => {
  it('store a state change, its event and its notification together or not at all', () => {
    const { storage, job, next } = setup();
    const change = (fail: boolean) => () => {
      storage.tx(() => {
        storage.jobs.update(job.id, 1, { state: 'INITIALIZING' }, 30);
        storage.events.append(event(job.id));
        storage.outbox.enqueue({
          id: next('notification'),
          dedupeKey: 'k',
          jobId: job.id,
          kind: 'READY',
          payload: {},
          at: 30,
        });
        if (fail) throw new Error('crash');
      });
    };
    expect(change(true)).toThrow('crash');
    expect(storage.jobs.get(job.id)).toEqual(job);
    expect(storage.events.lastSeq(job.id)).toBe(0);
    expect(storage.outbox.claimDue(100, 10)).toEqual([]);

    change(false)();
    expect(storage.jobs.get(job.id)?.state).toBe('INITIALIZING');
    expect(storage.events.lastSeq(job.id)).toBeGreaterThan(0);
    expect(storage.outbox.claimDue(100, 10)).toHaveLength(1);
  });

  it('lock out other writers from the start, before the first write', () => {
    const { storage, dataDir } = setup();
    const other = new Database(join(dataDir, 'reviewloop.db'), { timeout: 0 });
    onTestFinished(() => {
      other.close();
    });
    const write = () => other.exec('BEGIN IMMEDIATE; ROLLBACK');
    storage.tx(() => {
      expect(write).toThrow(/locked/);
    });
    expect(write).not.toThrow();
  });

  it('roll back an async function', () => {
    const { storage, job } = setup();
    expect(() =>
      storage.tx(async () => {
        storage.jobs.update(job.id, 1, { state: 'INITIALIZING' }, 30);
        await Promise.resolve();
      }),
    ).toThrow(/promise/);
    expect(storage.jobs.get(job.id)?.version).toBe(1);
  });

  it('undo only the inner part when a nested call fails and is handled', () => {
    const { storage, job } = setup();
    storage.tx(() => {
      storage.events.append(event(job.id, 'OUTER'));
      expect(() => {
        storage.tx(() => {
          storage.events.append(event(job.id, 'INNER'));
          throw new Error('inner');
        });
      }).toThrow('inner');
    });
    expect(storage.events.listAfter({ seq: 0, limit: 10 }).map((e) => e.type)).toEqual(['OUTER']);
  });
});

describe('events', () => {
  it('are numbered without gaps per job and in order across jobs', () => {
    const { storage, job, newJob } = setup();
    const second = storage.jobs.insert(newJob());
    append(storage, job.id, 'A');
    append(storage, second.id, 'B');
    expect(() => {
      storage.tx(() => {
        storage.events.append(event(job.id, 'LOST'));
        throw new Error('stop');
      });
    }).toThrow('stop');
    const last = append(storage, job.id, 'C');

    const all = storage.events.listAfter({ seq: 0, limit: 10 });
    expect(all.map((e) => [e.type, e.jobSeq])).toEqual([
      ['A', 1],
      ['B', 1],
      ['C', 2],
    ]);
    expect(all.map((e) => e.seq)).toEqual([...all.map((e) => e.seq)].sort((a, b) => a - b));
    expect(all[0]).toMatchObject({ ...event(job.id, 'A'), schemaVersion: '1.0' });

    const [first] = all;
    const replay = storage.events.listAfter({ seq: first?.seq ?? 0, jobId: job.id, limit: 10 });
    expect(replay).toEqual([last]);
    expect(storage.events.lastSeq(job.id)).toBe(last.seq);
    expect(storage.events.listAfter({ seq: 0, limit: 2 })).toHaveLength(2);
  });

  it('can be added only in a transaction', () => {
    const { storage, job } = setup();
    expect(codeOf(() => storage.events.append(event(job.id)))).toBe('NOT_IN_TRANSACTION');
  });
});

describe('leases', () => {
  const request = { resource: 'repo:1', jobId: null, ttlMs: 60 };
  const held = (storage: Storage, ...args: Parameters<Storage['leases']['assertHeld']>) =>
    codeOf(() => {
      storage.tx(() => {
        storage.leases.assertHeld(...args);
      });
    });

  it('have one holder until they expire', () => {
    const { storage, other } = setup();
    const second = other();
    const a = storage.leases.acquire({ ...request, holder: 'a', now: 0 });
    expect(a).toEqual({ resource: 'repo:1', holder: 'a', epoch: 1, expiresAt: 60 });
    expect(second.leases.acquire({ ...request, holder: 'b', now: 59 })).toBeUndefined();
    expect(second.leases.acquire({ ...request, holder: 'b', now: 60 })?.epoch).toBe(2);
  });

  it('stop a former holder from writing, renewing or releasing', () => {
    const { storage, job, other } = setup();
    const old = storage.leases.acquire({ ...request, holder: 'a', now: 0 });
    const current = other().leases.acquire({ ...request, holder: 'b', now: 60 });
    if (!old || !current) throw new Error('expected two leases');

    expect(
      codeOf(() => {
        storage.tx(() => {
          storage.jobs.update(job.id, 1, { state: 'INITIALIZING' }, 61);
          storage.leases.assertHeld(old, 61);
        });
      }),
    ).toBe('LEASE_LOST');
    expect(storage.jobs.get(job.id)?.state).toBe('QUEUED');
    expect(codeOf(() => storage.leases.renew(old, 61, 60))).toBe('LEASE_LOST');
    storage.leases.release(old);
    expect(held(storage, current, 61)).toBe('no error');
  });

  it('are not valid for the same holder after losing and regaining them', () => {
    const { storage } = setup();
    const first = storage.leases.acquire({ ...request, holder: 'a', now: 0 });
    const second = storage.leases.acquire({ ...request, holder: 'a', now: 60 });
    if (!first || !second) throw new Error('expected two leases');
    expect(held(storage, first, 61)).toBe('LEASE_LOST');
    expect(held(storage, second, 61)).toBe('no error');
  });

  it('can be renewed in time, and not after they expired', () => {
    const { storage } = setup();
    const lease = storage.leases.acquire({ ...request, holder: 'a', now: 0 });
    if (!lease) throw new Error('expected a lease');
    const renewed = storage.leases.renew(lease, 59, 60);
    expect(renewed.expiresAt).toBe(119);
    expect(held(storage, renewed, 118)).toBe('no error');
    expect(held(storage, renewed, 119)).toBe('LEASE_LOST');
    expect(codeOf(() => storage.leases.renew(renewed, 119, 60))).toBe('LEASE_LOST');
  });

  it('keep counting after a release', () => {
    const { storage, job } = setup();
    const lease = storage.leases.acquire({ ...request, holder: 'a', jobId: job.id, now: 0 });
    if (!lease) throw new Error('expected a lease');
    storage.leases.release(lease);
    expect(held(storage, lease, 1)).toBe('LEASE_LOST');
    expect(storage.leases.acquire({ ...request, holder: 'b', now: 1 })?.epoch).toBe(2);
  });

  it('can be checked only in a transaction', () => {
    const { storage } = setup();
    const lease = { resource: 'x', holder: 'a', epoch: 1, expiresAt: 1 };
    expect(
      codeOf(() => {
        storage.leases.assertHeld(lease, 0);
      }),
    ).toBe('NOT_IN_TRANSACTION');
  });
});

describe('attempts', () => {
  it('run once each, one at a time, counted per stage', () => {
    const { storage, job, next } = setup();
    const { attempts } = storage;
    const add = (stage: 'PLANNING' | 'IMPLEMENTING') =>
      attempts.insert({
        id: next('attempt'),
        jobId: job.id,
        stage,
        configHash: CONFIG_HASH,
        inputTree: TREE,
        provider: 'claude',
        requestedModel: 'claude-opus-5-5',
        effort: 'medium',
        createdAt: 40,
      });

    const first = add('PLANNING');
    expect(first).toMatchObject({ status: 'PREPARED', ordinal: 1, pid: null, iterationId: null });
    expect(() => add('IMPLEMENTING')).toThrow(/UNIQUE/);

    const process = { pid: 123, processStartedAt: 'Tue Jan  1 00:00:00 2026' };
    expect(attempts.start(first.id, process, 41)).toMatchObject({ status: 'RUNNING', ...process });
    expect(codeOf(() => attempts.start(first.id, process, 42))).toBe('VERSION_CONFLICT');
    expect(attempts.active(job.id)?.id).toBe(first.id);

    const failed = { status: 'FAILED', errorCode: 'TRANSIENT', errorDetail: 'reset' } as const;
    expect(attempts.finish(first.id, failed, 43)).toMatchObject({ ...failed, finishedAt: 43 });
    expect(codeOf(() => attempts.finish(first.id, { status: 'SUCCEEDED' }, 44))).toBe(
      'VERSION_CONFLICT',
    );
    expect(attempts.active(job.id)).toBeUndefined();

    expect(add('PLANNING').ordinal).toBe(2);
    expect(attempts.listByJob(job.id).map((a) => a.ordinal)).toEqual([1, 2]);
    expect(codeOf(() => attempts.finish(next('attempt'), { status: 'FAILED' }, 1))).toBe(
      'NOT_FOUND',
    );
  });
});

describe('iterations', () => {
  it('are listed in order and have unique numbers', () => {
    const { storage, job, next } = setup();
    const add = (number: number) => {
      const id = next('iteration');
      storage.iterations.insert({ id, jobId: job.id, number, startTree: TREE, startedAt: 5 });
      return id;
    };
    add(2);
    const first = add(1);
    expect(() => add(1)).toThrow(/UNIQUE/);
    storage.iterations.finish(first, 'b'.repeat(40), 6);
    expect(storage.iterations.listByJob(job.id).map((i) => [i.number, i.finishedAt])).toEqual([
      [1, 6],
      [2, null],
    ]);
    expect(
      codeOf(() => {
        storage.iterations.finish(next('iteration'), TREE, 6);
      }),
    ).toBe('NOT_FOUND');
  });
});

describe('outbox', () => {
  function queue() {
    const t = setup();
    const enqueue = (dedupeKey: string, at: number) =>
      t.storage.tx(() =>
        t.storage.outbox.enqueue({
          id: t.next('notification'),
          dedupeKey,
          jobId: t.job.id,
          kind: 'QUESTION',
          payload: { dedupeKey },
          at,
        }),
      );
    const claim = (now: number) => t.storage.outbox.claimDue(now, 10);
    return { ...t, outbox: t.storage.outbox, enqueue, claim };
  }

  it('sends one notification per subject, when it is due, in order', () => {
    const { outbox, enqueue, claim } = queue();
    expect([enqueue('late', 20), enqueue('early', 10), enqueue('late', 5)]).toEqual([
      true,
      true,
      false,
    ]);
    expect(claim(9)).toEqual([]);
    const claimed = claim(20);
    expect(claimed.map((n) => [n.dedupeKey, n.status, n.tries])).toEqual([
      ['early', 'SENDING', 1],
      ['late', 'SENDING', 1],
    ]);
    expect(claim(20)).toEqual([]);

    const [early] = claimed;
    if (!early) throw new Error('expected a notification');
    outbox.markSent(early.id, 21);
    expect(
      codeOf(() => {
        outbox.markSent(early.id, 22);
      }),
    ).toBe('VERSION_CONFLICT');
    expect(enqueue('early', 30)).toBe(false);
  });

  it('retries, recovers after a crash, and gives up', () => {
    const { outbox, enqueue, claim } = queue();
    enqueue('a', 0);
    const id = claim(0)[0]?.id ?? '';
    outbox.markUndelivered(id, 50);
    expect(claim(49)).toEqual([]);
    expect(claim(50)[0]?.tries).toBe(2);
    expect(outbox.requeueInterrupted()).toBe(1);
    expect(claim(50)[0]?.tries).toBe(3);
    outbox.markUndelivered(id, null);
    expect(outbox.requeueInterrupted()).toBe(0);
    expect(claim(1000)).toEqual([]);
  });

  it('accepts notifications only in a transaction', () => {
    const { outbox, job, next } = queue();
    const id = next('notification');
    expect(
      codeOf(() =>
        outbox.enqueue({ id, dedupeKey: 'x', jobId: job.id, kind: 'READY', payload: {}, at: 0 }),
      ),
    ).toBe('NOT_IN_TRANSACTION');
  });
});

describe('repositories', () => {
  it('are found by path and record what the user accepted', () => {
    const { storage, repositoryId, next } = setup();
    expect(storage.repositories.findByRoot('/other')).toBeUndefined();
    storage.repositories.acceptDisclosure(repositoryId, 7);
    expect(storage.repositories.findByRoot('/src/app')).toMatchObject({
      id: repositoryId,
      disclosureAcceptedAt: 7,
      noChecksAcceptedAt: null,
    });
    storage.repositories.acceptNoChecks(repositoryId, 8);
    expect(storage.repositories.get(repositoryId)?.noChecksAcceptedAt).toBe(8);
    expect(
      codeOf(() => {
        storage.repositories.acceptDisclosure(next('repository'), 7);
      }),
    ).toBe('NOT_FOUND');
    expect(() => {
      storage.repositories.insert({
        id: next('repository'),
        rootPath: '/src/app',
        gitCommonDir: 'x',
        createdAt: 1,
      });
    }).toThrow(/UNIQUE/);
  });
});

describe('job configurations', () => {
  it('must match their hash when stored and when read', () => {
    const { storage, sql } = setup();
    const record = { hash: CONFIG_HASH, profile: 'standard', json: CONFIG, createdAt: 1 };
    storage.jobConfigs.put({ ...record, createdAt: 99 });
    expect(storage.jobConfigs.get(CONFIG_HASH)).toEqual(record);
    expect(
      codeOf(() => {
        storage.jobConfigs.put({ ...record, json: '{}' });
      }),
    ).toBe('ROW_INVALID');
    sql(`UPDATE job_configs SET config_json = '{"config":{"x":1}}'`);
    expect(codeOf(() => storage.jobConfigs.get(CONFIG_HASH))).toBe('ROW_INVALID');
    expect(storage.jobConfigs.get('0'.repeat(64))).toBeUndefined();
  });
});
