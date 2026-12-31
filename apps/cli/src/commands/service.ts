import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CommandContext } from '../context.js';

const LABEL = 'dev.reviewloop.daemon';
const UNIT = 'reviewloop.service';

interface Program {
  readonly argv: readonly string[];
  /** A service gets a short PATH, without the places where Codex, Claude and Git may be. */
  readonly path: string;
}

const xml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Starts again after a crash, not after a clean stop. */
export const launchAgent = ({
  argv,
  path,
}: Program): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((arg) => `    <string>${xml(arg)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(path)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`;

/** systemd replaces `%` and, in commands, `$`. */
const quoted = (text: string): string =>
  `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;

export const systemdUnit = ({ argv, path }: Program): string => `[Unit]
Description=ReviewLoop

[Service]
ExecStart=${argv.map((arg) => quoted(arg).replaceAll('$', '$$$$')).join(' ')}
Environment=${quoted(`PATH=${path}`)}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;

const program = ({ env }: CommandContext): Program => ({
  argv: [process.execPath, fileURLToPath(new URL('../main.js', import.meta.url)), 'daemon', 'run'],
  path: env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
});

const fileOf = ({ home }: CommandContext): string =>
  process.platform === 'darwin'
    ? join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`)
    : join(home, '.config', 'systemd', 'user', UNIT);

const domain = (): string => `gui/${process.getuid?.() ?? 0}`;

/** Registers the daemon with the system and starts it. Returns the file of the service. */
export async function installService(context: CommandContext): Promise<string> {
  const { system } = context;
  const file = fileOf(context);
  mkdirSync(dirname(file), { recursive: true });
  if (process.platform === 'darwin') {
    // One that is loaded already does not see a new file.
    await system('launchctl', ['bootout', `${domain()}/${LABEL}`]).catch(() => undefined);
    writeFileSync(file, launchAgent(program(context)));
    await system('launchctl', ['bootstrap', domain(), file]);
  } else {
    writeFileSync(file, systemdUnit(program(context)));
    await system('systemctl', ['--user', 'daemon-reload']);
    await system('systemctl', ['--user', 'enable', '--now', UNIT]);
  }
  return file;
}

export async function uninstallService(context: CommandContext): Promise<void> {
  const { system } = context;
  const file = fileOf(context);
  if (!existsSync(file)) return;
  if (process.platform === 'darwin') {
    await system('launchctl', ['bootout', `${domain()}/${LABEL}`]).catch(() => undefined);
    rmSync(file);
  } else {
    await system('systemctl', ['--user', 'disable', '--now', UNIT]);
    rmSync(file);
    await system('systemctl', ['--user', 'daemon-reload']);
  }
}
