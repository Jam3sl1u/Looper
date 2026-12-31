// The daemon as a process of its own, that can be killed at an exact point.
import { createFakeProvider } from '@reviewloop/provider-fake';
import { startDaemon } from '@reviewloop/daemon';
import { goodAgents } from '../engine/agents.js';
import { createCrash, type CrashPoint } from '../engine/crash.js';

const { home, point } = JSON.parse(process.argv[2] ?? '') as {
  home: string;
  point: CrashPoint | 'notification';
};
const die = (): void => {
  process.kill(process.pid, 'SIGKILL');
};
const provider = createFakeProvider({ script: goodAgents() });
const daemon = await startDaemon({
  env: { PATH: process.env['PATH'], HOME: home, REVIEWLOOP_NO_PROVIDERS: '1' },
  home,
  providers: { codex: provider, claude: provider },
  notify: () => {
    if (point === 'notification') die();
    return Promise.resolve();
  },
  ...(point !== 'notification' && { wrap: createCrash(point, die).wrap }),
});
await daemon.ended;
