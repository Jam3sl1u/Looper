import { createFakeProvider } from '@reviewloop/provider-fake';
import type { JobReport } from '@reviewloop/runtime';
import { createSandboxRunner } from '@reviewloop/security';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../../apps/cli/src/cli.js';
import type { CommandContext } from '../../apps/cli/src/context.js';
import { type Behavior, goodAgents } from './engine/agents.js';
import { makeTmpDir } from './tmp-dir.js';
import { makeTmpRepo } from './tmp-repo.js';

/** False where the sandbox is missing. In CI it is always installed, so there these tests fail. */
export const canRunChecks = createSandboxRunner().check().ok || process.env['CI'] !== undefined;

/** Fails while a file in `src` contains BREAK. */
export const CHECK = `checks: [{ name: test, argv: [/bin/sh, -c, '! grep -rn BREAK src'] }]`;

/**
 * Everything real except the models: a repository with the branches `main` and `feature`, the
 * second one checked out, a home directory with a configuration, and the command line.
 */
export function makeSlice({
  base = { 'src/app.ts': 'base\n' },
  files = { 'src/app.ts': 'ok\n' },
  settings = CHECK,
  agents,
  env = {},
}: {
  readonly base?: Readonly<Record<string, string>>;
  readonly files?: Readonly<Record<string, string>>;
  readonly settings?: string;
  readonly agents?: Behavior;
  readonly env?: Readonly<Record<string, string>>;
} = {}) {
  const repo = makeTmpRepo();
  repo.commit('base', { ...base });
  repo.git('switch', '--quiet', '--create', 'feature');
  repo.commit('feature', { ...files });
  const home = makeTmpDir();
  const configDir = join(home, '.config/reviewloop');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'config.yaml'), `version: 1\n${settings}\n`);
  const notifications: string[] = [];
  const provider = createFakeProvider({ script: goodAgents(agents) });

  async function run(args: readonly string[], change: Partial<CommandContext> = {}) {
    const out = { stdout: '', stderr: '' };
    const code = await runCli(args, {
      env: { PATH: process.env['PATH'], HOME: home, REVIEWLOOP_NO_PROVIDERS: '1', ...env },
      home,
      cwd: repo.path,
      signal: new AbortController().signal,
      stdout: (text) => (out.stdout += text),
      stderr: (text) => (out.stderr += text),
      providers: { codex: provider, claude: provider },
      notify: ({ text }) => {
        notifications.push(text);
        return Promise.resolve();
      },
      ...change,
    });
    return { code, ...out };
  }
  return {
    repo,
    home,
    configDir,
    provider,
    /** What would have appeared on the desktop. */
    notifications,
    run,
    /** Starts a job with everything accepted, and returns its report. */
    async start(...args: string[]) {
      const result = await run(['start', '--accept-data-notice', '--json', ...args]);
      if (result.stdout === '') throw new Error(result.stderr);
      return { ...result, job: JSON.parse(result.stdout) as JobReport };
    },
    roles: () => provider.calls.map((call) => call.role),
    /** Text of a file on a branch. */
    show: (ref: string | null, file: string) => repo.git('show', `${ref ?? 'none'}:${file}`),
  };
}
