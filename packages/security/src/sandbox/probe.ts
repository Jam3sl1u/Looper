import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASE_VARIABLES, childEnv } from '../env.js';
import type { SandboxRunner } from './runner.js';

const TIMEOUT_MS = 20_000;

// Prints what it was able to do. Writing is judged from outside: bubblewrap hides a directory under
// an empty one, where files can be written that never reach the disk.
const ATTEMPTS = `
const fs = require('node:fs'), net = require('node:net');
const [secret, outside, inside, port] = process.argv.slice(1);
const attempt = (name, act) => { try { act(); console.log(name); } catch {} };
attempt('ran', () => {});
attempt('', () => fs.writeFileSync(inside, 'x'));
attempt('read a file outside', () => fs.readFileSync(secret));
attempt('', () => fs.writeFileSync(outside, 'x'));
const socket = net.connect(Number(port), '127.0.0.1');
const end = () => process.exit(0);
socket.once('connect', () => { console.log('opened a connection'); end(); });
socket.once('error', end);
setTimeout(end, 3000);
`;

export interface ProbeResult {
  /** The sandbox works, and nothing got out of it. */
  readonly ok: boolean;
  /** What went wrong. */
  readonly problems: readonly string[];
}

/** Tries to break out of the sandbox. A sandbox that is installed may still not hold. */
export async function probeSandbox(runner: SandboxRunner): Promise<ProbeResult> {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'rl-probe-')));
  const workspace = join(root, 'inside');
  const secret = join(root, 'secret');
  const outside = join(root, 'outside');
  const inside = join(workspace, 'file');
  mkdirSync(workspace);
  writeFileSync(secret, 'decoy');
  const server = createServer((socket) => socket.destroy());
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const command = await runner.wrap({
      argv: [process.execPath, '-e', ATTEMPTS, secret, outside, inside, String(port)],
      env: childEnv(process.env, { allow: BASE_VARIABLES, set: { TMPDIR: workspace } }),
      read: { deny: [root], allow: [workspace] },
      write: { allow: [workspace], deny: [] },
      hosts: [],
    });
    const done = await new Promise<string[]>((resolve) => {
      const [program = '', ...args] = command.argv;
      const child = spawn(program, args, {
        cwd: workspace,
        env: command.env,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: TIMEOUT_MS,
      });
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
      child.once('error', () => {
        resolve([]);
      });
      child.once('close', () => {
        resolve(output.split('\n').filter((line) => line !== ''));
      });
    }).finally(() => {
      command.release();
    });

    if (!done.includes('ran')) return { ok: false, problems: ['no command runs in the sandbox'] };
    const problems = done
      .filter((what) => what !== 'ran')
      .map((what) => `a command in the sandbox ${what}`);
    if (existsSync(outside)) problems.push('a command in the sandbox wrote a file outside');
    if (!existsSync(inside)) problems.push('a command cannot write where it may');
    return { ok: problems.length === 0, problems };
  } catch (error) {
    return { ok: false, problems: [error instanceof Error ? error.message : 'unknown error'] };
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}
