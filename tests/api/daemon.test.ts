import { connectLocally } from '@reviewloop/api-client/node';
import { ApiError, type EventEnvelope, JobDetails, JobHistory } from '@reviewloop/contracts';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { makeTmpDir } from '../support/tmp-dir.js';
import { makeTmpRepo } from '../support/tmp-repo.js';
import { startDaemon } from '@reviewloop/daemon';

async function setup(home = makeTmpDir()) {
  const env = { PATH: process.env['PATH'], HOME: home, REVIEWLOOP_NO_PROVIDERS: '1' };
  const daemon = await startDaemon({ env, home, providers: {}, notify: () => Promise.resolve() });
  const end = async () => {
    daemon.stop();
    await daemon.ended;
  };
  onTestFinished(end);
  const { port, token } = daemon.connection;
  const send = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) },
    });
  return { home, daemon, end, send, client: connectLocally({ client: 'cli', env, home }) };
}

/** A repository with a job that is stopped, because there are no providers here. */
async function withJob(t: Awaited<ReturnType<typeof setup>>) {
  const repo = makeTmpRepo();
  repo.commit('base', { a: '1' });
  repo.git('switch', '--quiet', '--create', 'feature');
  repo.commit('feature', { a: '2' });
  const accept = ['data', 'no-checks'];
  const { jobId } = await t.client.start({ repoPath: repo.path, accept });
  return { repo, jobId };
}

const dataDirOf = (home: string) =>
  process.platform === 'darwin'
    ? join(home, 'Library/Application Support/ReviewLoop')
    : join(home, '.local/share/reviewloop');

describe('the daemon', () => {
  it('says where it is, only to its user, and only while it runs', async () => {
    const { home, end, daemon } = await setup();
    const file = join(dataDirOf(home), 'daemon.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(daemon.connection);
    await end();
    expect(existsSync(file)).toBe(false);
  });

  it('is one for each user, and replaces what a killed one left', async () => {
    const { home, end, client } = await setup();
    await expect(setup(home)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' });
    expect(await client.health()).toEqual({ status: 'ok' });
    await end();
    const left = { version: 1, port: 1, pid: 1, token: 'f'.repeat(64) };
    writeFileSync(join(dataDirOf(home), 'daemon.json'), JSON.stringify(left));
    await expect(client.list()).rejects.toMatchObject({ name: 'DaemonUnreachable' });
    await setup(home);
    expect((await client.list()).items).toEqual([]);
  });

  it('stops when it is told to, also with an open event stream', async () => {
    const { client, daemon } = await setup();
    const controller = new AbortController();
    const reading = (async () => {
      for await (const item of client.follow({}, controller.signal)) expect(item).toBeNull();
    })();
    await client.shutdown();
    await daemon.ended;
    controller.abort();
    await reading;
  });

  it('cannot be reached from a website', async () => {
    const { daemon, send } = await setup();
    const { port, token } = daemon.connection;
    expect((await fetch(`http://127.0.0.1:${port}/api/v1/jobs`)).status).toBe(401);
    expect((await send('/jobs', { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    // A name of theirs that points to this machine.
    const status = await new Promise((resolve, reject) => {
      const headers = { Host: 'evil.example', Authorization: `Bearer ${token}` };
      httpRequest({ host: '127.0.0.1', port, path: '/api/v1/jobs', headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
        .on('error', reject)
        .end();
    });
    expect(status).toBe(403);
    const health = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    expect(await health.json()).toEqual({ status: 'ok' });
    expect(health.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('an error', () => {
  const post = (body: string, type = 'application/json') => ({
    method: 'POST',
    body,
    headers: { 'Content-Type': type },
  });

  it.each<[string, RequestInit, number, string]>([
    ['/nothing', {}, 404, 'NOT_FOUND'],
    ['/jobs/job_x', {}, 404, 'NOT_FOUND'],
    ['/jobs/..%2f..%2fetc', {}, 404, 'NOT_FOUND'],
    ['/jobs?limit=0', {}, 400, 'MALFORMED_REQUEST'],
    ['/jobs', post('{'), 400, 'MALFORMED_REQUEST'],
    ['/jobs', post('{"repoPath":"relative"}'), 400, 'MALFORMED_REQUEST'],
    ['/jobs', post('{"repoPath":"/","surprise":1}'), 400, 'MALFORMED_REQUEST'],
    ['/jobs', post('{"repoPath":"/nowhere"}'), 422, 'INVALID_REPOSITORY'],
    ['/jobs', post('repoPath=/', 'application/x-www-form-urlencoded'), 415, 'MALFORMED_REQUEST'],
  ])('of %s has the same shape as all others', async (path, init, status, code) => {
    const response = await (await setup()).send(path, init);
    expect(response.status).toBe(status);
    expect(ApiError.parse(await response.json())).toMatchObject({ code, retryable: false });
  });

  it('comes before a body that is too large was sent', async () => {
    const { port, token } = (await setup()).daemon.connection;
    // The daemon hangs up, so a client that is still sending may never see the answer.
    const [status, body] = await new Promise<[number | undefined, string]>((resolve, reject) => {
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': 100 * 1024 * 1024,
      };
      const request = httpRequest(
        { host: '127.0.0.1', port, path: '/api/v1/jobs', method: 'POST', headers },
        (response) => {
          let text = '';
          response.setEncoding('utf8').on('data', (part: string) => (text += part));
          response.on('end', () => {
            resolve([response.statusCode, text]);
          });
        },
      );
      request.on('error', reject);
      request.flushHeaders();
    });
    expect(status).toBe(413);
    expect(ApiError.parse(JSON.parse(body))).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });
});

describe('a job', () => {
  it('can be started, read, stopped and ended', async () => {
    const t = await setup();
    const { jobId, repo } = await withJob(t);
    const job = JobDetails.parse(await t.client.get(jobId));
    expect(job).toMatchObject({ repositoryPath: repo.path, resultCommit: null, findings: [] });
    expect((await t.client.list()).items).toMatchObject([{ id: jobId }]);
    JobHistory.parse(await t.client.history(jobId));
    await expect(t.client.patch(jobId)).rejects.toMatchObject({ code: 'NO_CHECKPOINT' });
    await expect(t.client.discard(jobId, { branch: 'delete', confirm: true })).rejects.toThrow(
      'cancel or accept the job first',
    );
    expect((await t.client.cancel(jobId)).state).toBe('CANCELLED');
    await expect(t.client.cancel(jobId)).rejects.toMatchObject({ status: 409 });
  });

  it('says what the user has to accept, one thing after the other', async () => {
    const { client } = await setup();
    const repo = makeTmpRepo();
    repo.commit('base', { a: '1' });
    repo.git('switch', '--quiet', '--create', 'feature');
    repo.commit('feature', { a: '2' });
    const notice = (kind: string) => ({ code: 'NOT_ACCEPTED', details: { notice: { kind } } });
    const start = (...accept: string[]) => client.start({ repoPath: repo.path, accept });
    await expect(start()).rejects.toMatchObject(notice('DATA'));
    await expect(start('data')).rejects.toMatchObject(notice('NO_CHECKS'));
    await start('no-checks');
  });

  it('shows files only of its own commits, and logs only of its own', async () => {
    const t = await setup();
    const { jobId, repo } = await withJob(t);
    const secret = repo.commit('later', { secret: 'x' });
    await expect(t.client.file(jobId, secret, 'secret')).rejects.toMatchObject({ status: 404 });
    await expect(t.client.log(jobId, 'a'.repeat(64))).rejects.toMatchObject({ status: 404 });
    await expect(t.client.log(jobId, '../../reviewloop.db')).rejects.toMatchObject({ status: 404 });
  });

  it('lists come in pages', async () => {
    const t = await setup();
    const first = await withJob(t);
    const second = await withJob(t);
    const page = await t.client.list(1);
    expect(page.items.map(({ id }) => id)).toEqual([second.jobId]);
    const rest = await t.client.list(1, page.nextCursor ?? '');
    expect(rest.items.map(({ id }) => id)).toEqual([first.jobId]);
  });
});

describe('events', () => {
  /** The first events after a position. */
  async function read(
    t: Awaited<ReturnType<typeof setup>>,
    from: { jobId?: string; after?: number },
    count: number,
  ): Promise<(EventEnvelope | null)[]> {
    const controller = new AbortController();
    const items: (EventEnvelope | null)[] = [];
    for await (const item of t.client.follow(from, controller.signal)) {
      items.push(item);
      if (items.length === count) break;
    }
    controller.abort();
    return items;
  }

  it('come again from any position, and the same ones', async () => {
    const t = await setup();
    const { jobId } = await withJob(t);
    await t.client.cancel(jobId);
    const all = await read(t, { after: 0 }, 2);
    expect(all[0]).toMatchObject({ jobId, type: 'JOB_CREATED' });
    const [second] = await read(t, { after: all[0]?.seq ?? 0 }, 1);
    expect(second).toEqual(all[1]);
  });

  it('of one job do not contain those of others', async () => {
    const t = await setup();
    await withJob(t);
    const { jobId } = await withJob(t);
    expect(await read(t, { jobId, after: 0 }, 1)).toMatchObject([{ jobId, type: 'JOB_CREATED' }]);
  });

  it('from another database start with a word that everything must be loaded again', async () => {
    const t = await setup();
    expect(await read(t, { after: 999 }, 1)).toEqual([null]);
  });

  it('go on without a gap when the daemon starts again', async () => {
    const t = await setup();
    const { jobId } = await withJob(t);
    const controller = new AbortController();
    const seen: string[] = [];
    const cancelled = (async () => {
      for await (const item of t.client.follow({ after: 0 }, controller.signal)) {
        seen.push(`${item?.seq ?? 'reset'}`);
        if (item?.payload['to'] === 'CANCELLED') return;
      }
    })();
    await t.end();
    const again = await setup(t.home);
    await again.client.cancel(jobId);
    await cancelled;
    expect(seen).not.toContain('reset');
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.map(Number)).toEqual(seen.map(Number).sort((a, b) => a - b));
  });
});
