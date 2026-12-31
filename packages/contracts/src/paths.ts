import { z } from 'zod';

// Without Node.js modules, because clients that run elsewhere use the contracts too.
const isAbsolute = (path: string): boolean => path.startsWith('/');
const join = (...parts: string[]): string => parts.join('/').replace(/\/{2,}/g, '/');

export interface AppPaths {
  readonly configDir: string;
  readonly dataDir: string;
  readonly logDir: string;
}

export function resolveAppPaths(system: {
  platform: string;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
}): AppPaths {
  const { platform, home, env } = system;
  if (!isAbsolute(home)) throw new Error('the home directory must be an absolute path');
  if (platform === 'darwin') {
    return {
      configDir: join(home, '.config', 'reviewloop'),
      dataDir: join(home, 'Library', 'Application Support', 'ReviewLoop'),
      logDir: join(home, 'Library', 'Logs', 'ReviewLoop'),
    };
  }
  if (platform !== 'linux') throw new Error(`unsupported platform: ${platform}`);
  // The XDG specification says to ignore relative values.
  const xdg = (name: string, ...fallback: string[]) => {
    const value = env[name];
    return value !== undefined && isAbsolute(value) ? value : join(home, ...fallback);
  };
  return {
    configDir: join(xdg('XDG_CONFIG_HOME', '.config'), 'reviewloop'),
    dataDir: join(xdg('XDG_DATA_HOME', '.local', 'share'), 'reviewloop'),
    logDir: join(xdg('XDG_STATE_HOME', '.local', 'state'), 'reviewloop', 'logs'),
  };
}

/** Tells clients of the same user how to reach the daemon. It lies in `dataDir`. */
export const CONNECTION_FILE = 'daemon.json';
export const Connection = z.strictObject({
  version: z.literal(1),
  port: z.int().min(1).max(65_535),
  pid: z.int().positive(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
});
export type Connection = z.infer<typeof Connection>;
