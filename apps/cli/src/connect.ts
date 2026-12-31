import { type Client, DaemonUnreachable } from '@reviewloop/api-client';
import { connectLocally } from '@reviewloop/api-client/node';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CommandContext } from './context.js';
import { startLog } from './daemon-process.js';

const START_MS = 20_000;
const POLL_MS = 50;

export const clientOf = ({ env, home }: Pick<CommandContext, 'env' | 'home'>): Client =>
  connectLocally({ client: 'cli', env, home });

export async function isRunning(client: Client): Promise<boolean> {
  try {
    // One that needs the token, because the port of a daemon that is gone may belong to another.
    await client.list(1);
    return true;
  } catch (error) {
    if (error instanceof DaemonUnreachable) return false;
    throw error;
  }
}

function complaint(context: CommandContext): string {
  try {
    return readFileSync(startLog(context), 'utf8').trim();
  } catch {
    return '';
  }
}

/** A client for the daemon, which is started if it is not running. */
export async function connect(context: CommandContext): Promise<Client> {
  const client = clientOf(context);
  if (await isRunning(client)) return client;
  await context.launch();
  for (const until = Date.now() + START_MS; Date.now() < until;) {
    if (await isRunning(client)) return client;
    await sleep(POLL_MS, undefined, { signal: context.signal });
  }
  throw new DaemonUnreachable(`ReviewLoop could not be started. ${complaint(context)}`.trim());
}
