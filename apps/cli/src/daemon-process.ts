import { resolveAppPaths } from '@reviewloop/contracts';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';

export type Environment = Readonly<Record<string, string | undefined>>;

/** What the daemon says before it can write its own log. */
export const startLog = ({ env, home }: { env: Environment; home: string }): string =>
  join(resolveAppPaths({ platform: process.platform, home, env }).logDir, 'daemon-start.log');

/** Starts a daemon that does not end with this terminal. */
export function launchDaemon(program: string, env: Environment, home: string): Promise<void> {
  const file = startLog({ env, home });
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  const log = openSync(file, 'w', 0o600);
  try {
    const child = spawn(process.execPath, [program, 'daemon', 'run'], {
      cwd: home,
      env: { ...env },
      detached: true,
      stdio: ['ignore', log, log],
    });
    return new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
  } finally {
    closeSync(log);
  }
}
