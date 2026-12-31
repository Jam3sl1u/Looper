// The command line as a process of its own, that can be killed at an exact point.
import { createFakeProvider } from '@reviewloop/provider-fake';
import { runCli } from '../../../apps/cli/src/cli.js';
import { goodAgents } from '../engine/agents.js';
import { createCrash, type CrashPoint } from '../engine/crash.js';

const { args, home, cwd, point } = JSON.parse(process.argv[2] ?? '') as {
  args: string[];
  home: string;
  cwd: string;
  point: CrashPoint | 'notification';
};
const die = (): void => {
  process.kill(process.pid, 'SIGKILL');
};
const provider = createFakeProvider({ script: goodAgents() });
process.exitCode = await runCli(args, {
  env: { PATH: process.env['PATH'], HOME: home, REVIEWLOOP_NO_PROVIDERS: '1' },
  home,
  cwd,
  signal: new AbortController().signal,
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  providers: { codex: provider, claude: provider },
  notify: () => {
    if (point === 'notification') die();
    return Promise.resolve();
  },
  ...(point !== 'notification' && { wrap: createCrash(point, die).wrap }),
});
