import { expect, it } from 'vitest';
import { resolveAppPaths } from '../src/index.js';

it('follows the macOS layout and ignores XDG variables there', () => {
  expect(
    resolveAppPaths({ platform: 'darwin', home: '/Users/me', env: { XDG_CONFIG_HOME: '/x' } }),
  ).toEqual({
    configDir: '/Users/me/.config/reviewloop',
    dataDir: '/Users/me/Library/Application Support/ReviewLoop',
    logDir: '/Users/me/Library/Logs/ReviewLoop',
  });
});

it('follows XDG on Linux and ignores relative values', () => {
  const env = { XDG_CONFIG_HOME: '/cfg', XDG_DATA_HOME: 'data', XDG_STATE_HOME: '' };
  expect(resolveAppPaths({ platform: 'linux', home: '/home/me', env })).toEqual({
    configDir: '/cfg/reviewloop',
    dataDir: '/home/me/.local/share/reviewloop',
    logDir: '/home/me/.local/state/reviewloop/logs',
  });
});

it('refuses other platforms and a relative home', () => {
  expect(() => resolveAppPaths({ platform: 'win32', home: '/x', env: {} })).toThrow('unsupported');
  expect(() => resolveAppPaths({ platform: 'linux', home: '', env: {} })).toThrow('absolute');
});
