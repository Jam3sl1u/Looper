import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quoteArgs } from './sandbox/quote.js';

const LAUNCHER = fileURLToPath(new URL('../bin/launcher.mjs', import.meta.url));
const KILL_AFTER_MS = 5000;

/** Identifies a process, also after its number was given to another one. */
export interface ProcessIdentity {
  readonly pid: number;
  readonly startedAt: string;
}

/** When a process started, as the system tells it. Undefined if there is no such process. */
export function processStartTime(pid: number): string | undefined {
  try {
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // The name in parentheses may contain anything. Field 22 is the start time.
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    }
    const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { LC_ALL: 'C' },
    }).trim();
    return out === '' ? undefined : out;
  } catch {
    return undefined;
  }
}

/**
 * Waits for a process that an earlier engine started, and ends it if it does not end by itself. The
 * launcher notices that its engine is gone and stops what it started.
 */
export async function endLeftover(
  { pid, startedAt }: ProcessIdentity,
  withinMs = 2 * KILL_AFTER_MS,
): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (processStartTime(pid) === startedAt) {
    if (Date.now() > deadline) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        return; // It just ended.
      }
    }
    await pause(50);
  }
}

export interface LaunchOptions {
  /** The program and its first arguments. Those given to `path` follow. */
  readonly command: readonly string[];
  /** Arguments to add right after another one. */
  readonly insert?: { readonly after: string; readonly args: readonly string[] };
  /** Exactly these arguments are passed on at once, without waiting for the engine. */
  readonly probe?: readonly string[];
  /** Called before the program starts. If it throws, the program never does. */
  readonly onSpawn: (process: ProcessIdentity) => void;
  readonly killAfterMs?: number;
}

export interface Launch {
  /** An executable that starts the command. Give it to the SDK instead of the real one. */
  readonly path: string;
  /** Variables that the executable needs. The command does not see them. */
  readonly env: Readonly<Record<string, string>>;
  /** The error of `onSpawn`, if it threw. */
  readonly error: () => Error | undefined;
  /** Stops the command and everything it started, and waits for that. */
  close(): Promise<void>;
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Prepares the start of one supervised program. */
export async function prepareLaunch(options: LaunchOptions): Promise<Launch> {
  const killAfterMs = options.killAfterMs ?? KILL_AFTER_MS;
  // mkdtemp makes it private to the user. The name stays short: socket paths are limited.
  const dir = mkdtempSync(join(tmpdir(), 'rl-'));
  const address = join(dir, 's');
  const token = randomBytes(16).toString('hex');
  let error: Error | undefined;
  let connection: Socket | undefined;
  let launcher: number | undefined;
  let group: number | undefined;

  function receive(socket: Socket, line: string): void {
    const [word, number] = line.split(' ');
    const pid = Number(number);
    if (!Number.isInteger(pid) || pid < 0) {
      socket.destroy();
    } else if (word === token && connection === undefined) {
      connection = socket;
      launcher = pid;
      try {
        options.onSpawn({ pid, startedAt: processStartTime(pid) ?? 'unknown' });
        socket.write('go\n');
      } catch (cause) {
        error = cause instanceof Error ? cause : new Error(String(cause));
        socket.destroy();
      }
    } else if (word === 'started' && socket === connection) {
      if (pid > 0) group = pid;
    } else socket.destroy();
  }

  const server = createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('error', () => undefined);
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      if (buffer.length > 1000) socket.destroy();
      for (const line of lines) receive(socket, line);
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, resolve);
    });
    // Names Node by its full path: PATH may offer another one, or none.
    const script = `#!/bin/sh\nexec ${quoteArgs([process.execPath, LAUNCHER])} "$@"\n`;
    writeFileSync(join(dir, 'run'), script, { mode: 0o700 });
  } catch (cause) {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    throw cause;
  }

  let closing: Promise<void> | undefined;
  async function shutDown(): Promise<void> {
    server.close();
    connection?.destroy();
    const deadline = Date.now() + killAfterMs + 1000;
    while (launcher !== undefined && isAlive(launcher) && Date.now() < deadline) await pause(10);
    // Only if the launcher was killed itself, or hangs.
    for (const pid of [group === undefined ? undefined : -group, launcher]) {
      if (pid === undefined) continue;
      try {
        if (pid < 0 || isAlive(pid)) process.kill(pid, 'SIGKILL');
      } catch {
        // Gone already.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }

  return {
    path: join(dir, 'run'),
    env: {
      REVIEWLOOP_LAUNCH: JSON.stringify({
        socket: address,
        token,
        command: options.command,
        insert: options.insert,
        probe: options.probe,
        killAfterMs,
      }),
    },
    error: () => error,
    close: () => (closing ??= shutDown()),
  };
}
