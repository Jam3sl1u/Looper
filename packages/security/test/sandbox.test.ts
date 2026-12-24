import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import {
  createSandboxRunner,
  prepareLaunch,
  probeSandbox,
  type SandboxCommand,
  SandboxError,
  type SandboxRunner,
} from '../src/index.js';

const runner = createSandboxRunner();
afterAll(() => runner.close());

// A missing sandbox fails these tests in CI, where it is always installed.
const available = runner.check().ok || process.env['CI'] !== undefined;

let home = '';
let repo = '';
beforeEach(() => {
  home = realpathSync.native(makeTmpDir());
  repo = join(home, 'a repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  writeFileSync(join(repo, 'code'), 'code\n');
  writeFileSync(join(home, 'secret'), 'secret\n');
  symlinkSync(join(home, 'secret'), join(repo, 'link'));
});

async function sh(script: string, change: Partial<SandboxCommand> = {}) {
  const command = await runner.wrap({
    argv: ['/bin/sh', '-c', script],
    env: { PATH: process.env['PATH'] ?? '', TMPDIR: repo },
    read: { deny: [home], allow: [repo] },
    write: { allow: [repo], deny: [join(repo, '.git')] },
    hosts: [],
    ...change,
  });
  try {
    return await run(command.argv, command.env);
  } finally {
    command.release();
  }
}

// Never spawnSync: this process holds the sandbox's proxy, which must keep running.
async function run([program = '', ...args]: readonly string[], env: Record<string, string>) {
  const child = spawn(program, args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const status = await new Promise((resolve) => child.once('close', resolve));
  return { status, output };
}

describe.skipIf(!available)('the sandbox', () => {
  it('passes its own escape test', async () => {
    expect(await probeSandbox(runner)).toEqual({ ok: true, problems: [] });
  });

  it('allows reading and writing in the repository, with its own temporary directory', async () => {
    const result = await sh('cat code; echo new > file; echo "$TMPDIR"; exit 3');
    expect(result).toMatchObject({ status: 3, output: `code\n${repo}\n` });
    expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('new\n');
  });

  it.each(['cat ../secret', 'cat link', 'cp ../secret copy'])(
    'stops reading: %s',
    async (script) => {
      const { status, output } = await sh(script);
      expect(status).not.toBe(0);
      expect(output).not.toContain('secret');
    },
  );

  it.each([
    ['../new', 'echo x > ../new'],
    ['secret', 'echo x > link'],
    ['a repo/.git/hook', 'echo x > .git/hook'],
  ])('stops writing to %s', async (file, script) => {
    await sh(script);
    const path = join(home, file);
    expect(existsSync(path) && readFileSync(path, 'utf8') !== 'secret\n').toBe(false);
  });

  it('allows no writing at all when nothing is listed', async () => {
    await sh('echo x > file', { write: { allow: [], deny: [] } });
    expect(existsSync(join(repo, 'file'))).toBe(false);
  });

  it('gives a command no variable that it was not given', async () => {
    process.env['LEAK_TEST'] = 'leaked';
    const { output } = await sh('env');
    delete process.env['LEAK_TEST'];
    expect(output).toContain('PATH=');
    expect(output).not.toContain('leaked');
  });

  it('refuses hosts that are not listed, with and without the proxy', async () => {
    const curl = (more: string) =>
      `curl -s -o /dev/null -m 3 ${more} https://example.com; echo "exit $?"`;
    expect((await sh(curl(''))).output).not.toContain('exit 0');
    expect((await sh(curl("--noproxy '*'"))).output).not.toContain('exit 0');
  });

  it('allows a host for the command that lists it, and for no other', async () => {
    const server = createServer((_, response) => response.end('hello'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    const curl = `curl -s -m 5 --noproxy '' http://localhost:${port}`;
    const [allowed, other] = await Promise.all([sh(curl, { hosts: ['localhost'] }), sh(curl)]);
    expect(allowed.output).toBe('hello');
    expect(other.output).not.toContain('hello');
  });

  it('ends a background process with its command', async () => {
    const command = await runner.wrap({
      argv: ['/bin/sh', '-c', `(sleep 1; echo late > late) & echo started`],
      env: { PATH: process.env['PATH'] ?? '' },
      read: { deny: [], allow: [] },
      write: { allow: [repo], deny: [] },
      hosts: [],
    });
    const launch = await prepareLaunch({ command: command.argv, onSpawn: () => undefined });
    const { output } = await run([launch.path], { ...command.env, ...launch.env });
    expect(output).toBe('started\n');
    await launch.close();
    command.release();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(existsSync(join(repo, 'late'))).toBe(false);
  });
});

it('the escape test notices a sandbox that does nothing', async () => {
  const none: SandboxRunner = {
    name: 'none',
    check: () => ({ ok: true, problems: [] }),
    wrap: ({ argv, env }) => Promise.resolve({ argv, env, release: () => undefined }),
    close: () => Promise.resolve(),
  };
  expect(await probeSandbox(none)).toEqual({
    ok: false,
    problems: [
      'a command in the sandbox read a file outside',
      'a command in the sandbox opened a connection',
      'a command in the sandbox wrote a file outside',
    ],
  });
  const missing = { ...none, wrap: () => Promise.reject(new SandboxError('bwrap is missing')) };
  expect(await probeSandbox(missing)).toEqual({ ok: false, problems: ['bwrap is missing'] });
});

it.runIf(process.platform === 'linux')(
  'nothing is wrapped when the program is missing',
  async () => {
    const path = process.env['PATH'];
    process.env['PATH'] = '/nowhere';
    try {
      const status = runner.check();
      expect(status.ok).toBe(false);
      expect(status.problems[0]?.remedy).toContain('bubblewrap');
      await expect(sh('true')).rejects.toThrow(SandboxError);
    } finally {
      process.env['PATH'] = path;
    }
  },
);
