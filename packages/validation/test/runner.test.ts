import { SandboxUnavailableError } from '@reviewloop/core/ports';
import { createRedactor, type SandboxRunner } from '@reviewloop/security';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { createCheckRunner, REGISTRY_HOSTS } from '../src/index.js';
import { hostsFor } from '../src/hosts.js';
import { available, makeCheckWorld, sandbox } from './setup.js';

afterAll(() => sandbox.close());

describe.skipIf(!available)('a command', () => {
  it('passes with exit code 0, and its output is the log', async () => {
    const { run, runner } = makeCheckWorld();
    const result = await run('cat code; echo warning >&2');
    expect(result).toMatchObject({ outcome: 'PASSED', exitCode: 0, failureSignature: null });
    expect(result.log).toMatchObject({ truncated: false, redacted: true });
    expect(result.log?.content).toContain('code\n');
    expect(result.log?.content).toContain('warning\n');
    expect(result.durationMs).toBeGreaterThan(0);
    expect(runner.sandbox).toBe(process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap');
  });

  it('fails with any other code, and names failing tests where the output does', async () => {
    const { run, workspace } = makeCheckWorld();
    expect(await run('exit 3')).toMatchObject({
      outcome: 'FAILED',
      exitCode: 3,
      failureSignature: null,
    });
    expect(await run(`printf '1..1\\nnot ok 1 - ${workspace}/a breaks\\n'; exit 1`)).toMatchObject({
      failureSignature: 'tests 1 ["a breaks"]',
    });
    expect(await run('kill -SEGV $$')).toMatchObject({ outcome: 'FAILED' });
  });

  it.each([
    ['a missing program', ['no-such-program']],
    ['a missing program in the worktree', ['./gradlew']],
    ['a file that is no program', ['./code']],
    ['a program that a script misses', ['/bin/sh', '-c', 'no-such-program']],
  ])('says nothing about the code with %s', async (_, argv) => {
    const result = await makeCheckWorld().run(argv);
    expect(result.outcome).toBe('ERROR');
    expect(result.log?.content).not.toBe('');
  });

  it('gets arguments as they are', async () => {
    const args = ['a b', '$HOME', '"', "'", '*', '; echo x', ''];
    const { run } = makeCheckWorld();
    const script = 'console.log(JSON.stringify(process.argv.slice(1)))';
    const { log } = await run([process.execPath, '-e', script, ...args]);
    expect(JSON.parse(log?.content ?? '')).toEqual(args);
  });

  it('keeps its home for the job, and loses its temporary files', async () => {
    const { run, dataDir } = makeCheckWorld();
    await run('echo cached > "$HOME/cache"; echo x > "$TMPDIR/x"');
    expect((await run('cat "$HOME/cache"; ls "$TMPDIR"')).log?.content).toBe('cached\n');
    expect(readdirSync(join(dataDir, 'checks/tmp'))).toEqual([]);
  });

  it('gets only the variables of the design, and those that the user names', async () => {
    const { run, dataDir } = makeCheckWorld({
      ANTHROPIC_API_KEY: 'key-of-the-user',
      GIT_DIR: '/x',
      WANTED: 'yes',
    });
    const { log } = await run('env', { env: ['WANTED', 'UNSET'] });
    const variables = new Map(
      (log?.content ?? '').split('\n').map((line) => line.split('=', 2) as [string, string]),
    );
    expect(variables.get('CI')).toBe('1');
    expect(variables.get('WANTED')).toBe('yes');
    expect(variables.get('HOME')).toBe(join(dataDir, 'checks/homes/job_1'));
    expect([...variables.keys()].filter((name) => /ANTHROPIC|GIT_DIR|UNSET/.test(name))).toEqual(
      [],
    );
  });

  it('has no secrets in its log', async () => {
    const { run } = makeCheckWorld({ DB_PASSWORD: 'correct-horse' });
    const { log } = await run('echo "pw $DB_PASSWORD"', { env: ['DB_PASSWORD'] });
    expect(log?.content).toBe('pw [redacted:environment]\n');
  });
});

describe.skipIf(!available)('a command cannot', () => {
  it.each(['.ssh/id_ed25519', '.netrc', '.claude/credentials', 'data/reviewloop.db'])(
    'read ~/%s',
    async (file) => {
      const { run, home } = makeCheckWorld();
      const { log } = await run(['/bin/cat', join(home, file)]);
      expect(log?.content).not.toContain('TOP-SECRET');
    },
  );

  it('write to the user, to Git, or to ReviewLoop', async () => {
    const { run, home, repo, dataDir, workspace } = makeCheckWorld();
    const link = readFileSync(join(workspace, '.git'), 'utf8');
    const targets = [
      join(home, 'new'),
      join(repo.path, 'new'),
      join(repo.path, '.git/hooks/pre-commit'),
      join(repo.path, '.git/config'),
      join(dataDir, 'new'),
      join(workspace, '.git'),
    ];
    for (const target of targets) await run(['/bin/sh', '-c', 'echo x >> "$0"', target]);
    await run('rm -f .git; git config core.fsmonitor evil; git add code; git update-ref -d HEAD');
    expect(targets.slice(0, 3).map((file) => existsSync(file))).toEqual([false, false, false]);
    expect(existsSync(join(dataDir, 'new'))).toBe(false);
    expect(readFileSync(join(workspace, '.git'), 'utf8')).toBe(link);
    expect(readFileSync(join(repo.path, '.git/config'), 'utf8')).not.toMatch(/^x$|evil/m);
    expect(repo.git('rev-parse', 'job')).toBe(repo.git('rev-parse', 'main'));
  });

  it('reach the network, except the hosts that the user lists', async () => {
    const server = createServer((_, response) => response.end('hello'));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    const { run } = makeCheckWorld();
    const curl = `curl -s -m 5 http://localhost:${port}`;
    expect((await run(curl)).log?.content).not.toContain('hello');
    expect((await run(curl, { network: true })).log?.content).not.toContain('hello');
    expect((await run(curl, { network: ['localhost'] })).log?.content).toBe('hello');
    expect(hostsFor(true)).toBe(REGISTRY_HOSTS);
  });
});

describe('without a sandbox', () => {
  it.each<[string, Partial<SandboxRunner>]>([
    ['that starts', { check: () => ({ ok: false, problems: [] }) }],
    ['that holds', {}],
  ])('%s, nothing runs', async (_, change) => {
    const dir = makeTmpDir();
    const ran = join(dir, 'ran');
    const runner = createCheckRunner({
      env: process.env,
      home: dir,
      sandbox: {
        name: 'none',
        check: () => ({ ok: true, problems: [] }),
        wrap: ({ argv, env }) => Promise.resolve({ argv, env, release: () => undefined }),
        close: () => Promise.resolve(),
        ...change,
      },
      redactor: createRedactor({}),
      stateDir: join(dir, 'state'),
      ownDirs: [],
    });
    writeFileSync(join(dir, 'x'), '');
    await expect(
      runner.run(
        {
          kind: 'BASELINE',
          workspace: dir,
          command: { name: 'x', argv: ['touch', ran], network: false, env: [], timeoutMs: 1000 },
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(SandboxUnavailableError);
    expect(existsSync(ran)).toBe(false);
  });
});
