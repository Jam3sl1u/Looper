import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import {
  installService,
  launchAgent,
  systemdUnit,
  uninstallService,
} from '../src/commands/service.js';
import type { CommandContext } from '../src/context.js';

const program = {
  argv: ['/opt/my node/node', '/home/a$b/100%/"main".js', 'daemon', 'run'],
  path: '/usr/bin:/home/a&b/bin',
};

it('a systemd unit keeps special characters of paths', () => {
  const unit = systemdUnit(program);
  expect(unit).toContain(
    'ExecStart="/opt/my node/node" "/home/a$$b/100%%/\\"main\\".js" "daemon" "run"\n',
  );
  expect(unit).toContain('Environment="PATH=/usr/bin:/home/a&b/bin"\n');
});

it('a launch agent keeps them too', () => {
  const agent = launchAgent(program);
  expect(agent).toContain('<string>/home/a$b/100%/"main".js</string>');
  expect(agent).toContain('<string>/usr/bin:/home/a&amp;b/bin</string>');
});

it('a service is registered, and removed without a trace', async () => {
  const calls: string[] = [];
  const context = {
    env: { PATH: '/usr/bin' },
    home: makeTmpDir(),
    system: (command: string, args: readonly string[]) => {
      calls.push([command, ...args].join(' '));
      return Promise.resolve();
    },
  } as unknown as CommandContext;
  const file = await installService(context);
  expect(readFileSync(file, 'utf8')).toContain('daemon');
  expect(calls.at(-1)).toMatch(/^systemctl --user enable --now|^launchctl bootstrap/);
  await uninstallService(context);
  expect(existsSync(file)).toBe(false);
  await uninstallService(context);
});
