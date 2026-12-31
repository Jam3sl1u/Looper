import { startDaemon } from '@reviewloop/daemon';
import { setTimeout as sleep } from 'node:timers/promises';
import { clientOf, connect, isRunning } from '../connect.js';
import type { CommandContext } from '../context.js';
import { installService, uninstallService } from './service.js';

const STOP_MS = 30_000;
const POLL_MS = 100;

/** Is the daemon, until it is told to stop. */
export async function run({ env, home, signal }: CommandContext): Promise<number> {
  const daemon = await startDaemon({ env, home });
  if (signal.aborted) daemon.stop();
  signal.addEventListener('abort', () => {
    daemon.stop();
  });
  await daemon.ended;
  return 0;
}

export async function start(context: CommandContext): Promise<number> {
  await connect(context);
  context.stdout('ReviewLoop is running.\n');
  return 0;
}

export async function status(context: CommandContext): Promise<number> {
  const running = await isRunning(clientOf(context));
  context.stdout(running ? 'ReviewLoop is running.\n' : 'ReviewLoop is not running.\n');
  return running ? 0 : 3;
}

async function end(context: CommandContext): Promise<boolean> {
  const client = clientOf(context);
  if (!(await isRunning(client))) return true;
  await client.shutdown();
  for (const until = Date.now() + STOP_MS; Date.now() < until;) {
    if (!(await isRunning(client))) return true;
    await sleep(POLL_MS, undefined, { signal: context.signal });
  }
  return false;
}

export async function stop(context: CommandContext): Promise<number> {
  const { stdout, stderr } = context;
  if (!(await end(context))) {
    stderr('ReviewLoop is still stopping.\n');
    return 1;
  }
  stdout('ReviewLoop is not running. Unfinished reviews go on when it starts again.\n');
  return 0;
}

export async function install(context: CommandContext): Promise<number> {
  // Else the service would find the place taken.
  await end(context);
  const file = await installService(context);
  await connect({ ...context, launch: () => Promise.resolve() });
  context.stdout(`ReviewLoop is running, and starts when you log in. Service: ${file}\n`);
  return 0;
}

export async function uninstall(context: CommandContext): Promise<number> {
  await end(context);
  await uninstallService(context);
  context.stdout('ReviewLoop does not start by itself any more. Your data is still there.\n');
  return 0;
}
