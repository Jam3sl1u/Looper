import { type Connection, CONNECTION_FILE } from '@reviewloop/contracts';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Tells the clients of this user where the daemon is. Nobody else can read it. */
export function writeConnection(dataDir: string, connection: Connection): void {
  const file = join(dataDir, CONNECTION_FILE);
  const temporary = `${file}.new`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, JSON.stringify(connection), { mode: 0o600, flag: 'wx' });
  renameSync(temporary, file);
}

/** Leaves the file of a daemon that came after us. */
export function removeConnection(dataDir: string, { token }: Connection): void {
  const file = join(dataDir, CONNECTION_FILE);
  try {
    if (readFileSync(file, 'utf8').includes(token)) rmSync(file);
  } catch {
    // It is gone.
  }
}
