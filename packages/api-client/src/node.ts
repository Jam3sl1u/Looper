import {
  type ClientKind,
  Connection,
  CONNECTION_FILE,
  resolveAppPaths,
} from '@reviewloop/contracts';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type Client, createClient, DaemonUnreachable } from './client.js';

export interface LocalOptions {
  readonly client: ClientKind;
  readonly home?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Where the daemon of this user says it is. It may have ended without a word. */
export function readConnection({
  home = homedir(),
  env = process.env,
}: Omit<LocalOptions, 'client'>) {
  const { dataDir } = resolveAppPaths({ platform: process.platform, home, env });
  try {
    return Connection.parse(JSON.parse(readFileSync(join(dataDir, CONNECTION_FILE), 'utf8')));
  } catch {
    return null;
  }
}

/** A client for the daemon of this user. */
export const connectLocally = (options: LocalOptions): Client =>
  createClient({
    client: options.client,
    locate: () => {
      const connection = readConnection(options);
      if (!connection) throw new DaemonUnreachable('ReviewLoop is not running');
      return {
        baseUrl: `http://127.0.0.1:${connection.port}`,
        headers: { Authorization: `Bearer ${connection.token}` },
      };
    },
  });
