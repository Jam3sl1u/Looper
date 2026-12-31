import * as fc from 'fast-check';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { until } from '../../../tests/support/clock.js';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import {
  endLeftover,
  type LaunchOptions,
  prepareLaunch,
  processStartTime,
  quoteArgs,
} from '../src/index.js';

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const NODE = process.execPath;

/** Prepares a launch of a Node script and returns how to start it, as an SDK would. */
async function prepare(script: string, options: Partial<LaunchOptions> = {}) {
  const dir = makeTmpDir();
  const file = join(dir, 'program.mjs');
  writeFileSync(file, script);
  const spawned: { pid: number; startedAt: string }[] = [];
  const launch = await prepareLaunch({
    command: [NODE, file],
    onSpawn: (process) => {
      spawned.push(process);
    },
    ...options,
  });
  onTestFinished(() => launch.close());
  const start = (...args: string[]) => {
    const child = spawn(launch.path, args, {
      env: { ...launch.env, OUT: join(dir, 'out') },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    const exit = new Promise<number | null>((resolve) => child.once('close', resolve));
    return { child, exit, stdout: () => stdout };
  };
  return { launch, start, spawned, out: join(dir, 'out') };
}

describe('a launch', () => {
  it('passes arguments, input, output and the exit code on, and hides its own variables', async () => {
    const { start, spawned } = await prepare(
      `process.stdin.on('data', (d) => {
         console.log(JSON.stringify([process.argv.slice(2), String(d), process.env.REVIEWLOOP_LAUNCH ?? null]));
         process.exit(3);
       });`,
      { insert: { after: 'exec', args: ['--strict'] } },
    );
    const { child, exit, stdout } = start('exec', 'a b', "it's");
    child.stdin.write('hello');
    expect(await exit).toBe(3);
    expect(JSON.parse(stdout())).toEqual([['exec', '--strict', 'a b', "it's"], 'hello', null]);
    expect(spawned).toMatchObject([{ pid: child.pid }]);
    expect(spawned[0]?.startedAt).not.toBe('unknown');
  });

  it('starts nothing when the engine refuses', async () => {
    const problem = new Error('the job was paused');
    const { launch, start, out } = await prepare(
      `import { writeFileSync } from 'node:fs'; writeFileSync(process.env.OUT, 'ran');`,
      {
        onSpawn: () => {
          throw problem;
        },
      },
    );
    expect(await start().exit).toBe(70);
    expect(launch.error()).toBe(problem);
    expect(existsSync(out)).toBe(false);
  });

  it('removes its files when it is closed', async () => {
    const { launch, spawned } = await prepare('');
    await launch.close();
    expect(existsSync(dirname(launch.path))).toBe(false);
    expect(spawned).toEqual([]);
  });

  it('answers a harmless question without the engine', async () => {
    const { start, spawned } = await prepare(`console.log('help')`, { probe: ['exec', '--help'] });
    const { exit, stdout } = start('exec', '--help');
    expect(await exit).toBe(0);
    expect(stdout()).toBe('help\n');
    expect(spawned).toEqual([]);
  });

  it('keeps its directory private', async () => {
    const { launch } = await prepare('');
    expect(statSync(dirname(launch.path)).mode & 0o777).toBe(0o700);
  });

  // Starts a child of its own. Both ignore the polite signal.
  const STUBBORN = `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    process.on('SIGTERM', () => {});
    if (process.argv[2] !== 'child') {
      const child = spawn(process.execPath, [process.argv[1], 'child'], { stdio: 'ignore' });
      writeFileSync(process.env.OUT, process.pid + ' ' + child.pid);
    }
    setInterval(() => {}, 1000);`;
  const pidsIn = async (out: string): Promise<number[]> => {
    await until(() => existsSync(out) && readFileSync(out, 'utf8').includes(' '));
    return readFileSync(out, 'utf8').split(' ').map(Number);
  };

  it.each<[string, (child: { kill(s: NodeJS.Signals): unknown }) => void]>([
    ['is closed', () => undefined],
    ['gets SIGTERM', (child) => child.kill('SIGTERM')],
    ['is killed itself', (child) => child.kill('SIGKILL')],
  ])('leaves no process when it %s', async (_, act) => {
    const { launch, start, out } = await prepare(STUBBORN, { killAfterMs: 200 });
    const { child, exit } = start();
    const pids = await pidsIn(out);
    expect(pids.every(isAlive)).toBe(true);
    act(child);
    await launch.close();
    await exit;
    await until(() => !pids.some(isAlive));
  });

  it('leaves no process of a program that ended by itself', async () => {
    const { start, out } = await prepare(`
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const child = spawn('sleep', ['60'], { stdio: 'ignore' });
      writeFileSync(process.env.OUT, process.pid + ' ' + child.pid);
      process.exit(0);`);
    expect(await start().exit).toBe(0);
    const pids = await pidsIn(out);
    await until(() => !pids.some(isAlive));
  });

  it('stops the program when the engine is killed', async () => {
    const dir = makeTmpDir();
    const out = join(dir, 'out');
    writeFileSync(join(dir, 'program.mjs'), STUBBORN);
    // A small engine of its own: it lets the launcher go, then is killed.
    writeFileSync(
      join(dir, 'engine.mjs'),
      `import { createServer } from 'node:net';
       import { spawn } from 'node:child_process';
       createServer((s) => s.once('data', () => s.write('go\\n'))).listen(${JSON.stringify(join(dir, 's'))}, () => {
         spawn(process.execPath, [${JSON.stringify(join(import.meta.dirname, '../bin/launcher.mjs'))}], {
           stdio: 'ignore', detached: true,
           env: { OUT: ${JSON.stringify(out)}, REVIEWLOOP_LAUNCH: JSON.stringify({
             socket: ${JSON.stringify(join(dir, 's'))}, token: 't', killAfterMs: 200,
             command: [process.execPath, ${JSON.stringify(join(dir, 'program.mjs'))}] }) },
         });
       });`,
    );
    const engine = spawn(NODE, [join(dir, 'engine.mjs')], { stdio: 'ignore' });
    const pids = await pidsIn(out);
    engine.kill('SIGKILL');
    await until(() => !pids.some(isAlive));
  });
});

it('processStartTime tells processes apart', () => {
  expect(processStartTime(process.pid)).toBe(processStartTime(process.pid));
  expect(processStartTime(process.pid)).toMatch(/\d/);
  expect(processStartTime(2 ** 30)).toBeUndefined();
});

it('quoteArgs gives a real shell the same arguments back', () => {
  const text = fc.string({ unit: 'binary' }).filter((s) => !s.includes('\0') && s.isWellFormed());
  // One shell for many arguments keeps this quick.
  void fc.assert(
    fc.property(fc.array(text, { minLength: 1, maxLength: 20 }), (args) => {
      const out = execFileSync('/bin/sh', ['-c', `printf '%s\\0' ${quoteArgs(args)}`]);
      expect(out.toString('utf8').split('\0').slice(0, -1)).toEqual(args);
    }),
  );
  expect(() => quoteArgs(['a\0b'])).toThrow();
});

describe('a process that an earlier engine left', () => {
  const sleeper = () => {
    const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
    onTestFinished(() => {
      child.kill('SIGKILL');
    });
    const pid = child.pid ?? 0;
    return { child, pid, startedAt: processStartTime(pid) ?? '' };
  };

  it('is ended when it does not end by itself', async () => {
    const { child, ...left } = sleeper();
    const ended = new Promise((resolve) =>
      child.once('exit', (_, signal) => {
        resolve(signal);
      }),
    );
    await endLeftover(left, 100);
    expect(await ended).toBe('SIGKILL');
  });

  it('is left alone when its number now belongs to another program', async () => {
    const { pid } = sleeper();
    await endLeftover({ pid, startedAt: 'long ago' }, 0);
    expect(isAlive(pid)).toBe(true);
  });
});
