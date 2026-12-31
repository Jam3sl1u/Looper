// `pnpm test:live`: small runs with the real providers and the user's own logins.
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';

const stop = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
if (process.env.REVIEWLOOP_LIVE !== '1') {
  stop('This uses your plan. To allow it, run: REVIEWLOOP_LIVE=1 pnpm test:live');
}
if (!process.stdin.isTTY || !process.stdout.isTTY) stop('Run this in a terminal, because it asks.');

process.stdout.write(
  'This makes 4 small runs, 2 with Codex and 2 with Claude, using your logins and plan quota.\n' +
    'It works in temporary repositories and stops if a run would cost extra.\n',
);
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const answer = await terminal.question('Continue? Type "yes": ');
terminal.close();
if (answer.trim().toLowerCase() !== 'yes') stop('Nothing was started.');

const args = ['exec', 'vitest', 'run', '--config', 'vitest.live.config.ts'];
process.exit(spawnSync('pnpm', args, { stdio: 'inherit' }).status ?? 1);
