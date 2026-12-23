import { isAbsolute, join } from 'node:path';

export interface AppPaths {
  readonly configDir: string;
  readonly dataDir: string;
  readonly logDir: string;
}

export function resolveAppPaths(system: {
  platform: NodeJS.Platform;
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
