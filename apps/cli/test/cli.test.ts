import { describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { makeTmpRepo } from '../../../tests/support/tmp-repo.js';
import { startDaemon, type Daemon } from '@reviewloop/daemon';
import { runCli } from '../src/cli.js';
import type { CommandContext } from '../src/context.js';
import { formatReport } from '../src/commands/doctor.js';

async function run(
  args: readonly string[],
  signal = new AbortController().signal,
  change: Partial<CommandContext> = {},
) {
  const home = makeTmpDir();
  const out = { stdout: '', stderr: '' };
  // Without the last one, this would start the real programs.
  const env = { PATH: process.env['PATH'], HOME: home, REVIEWLOOP_NO_PROVIDERS: '1' };
  let daemon: Daemon | undefined;
  const code = await runCli(args, {
    env,
    home,
    launch: async () => {
      daemon = await startDaemon({ env, home });
    },
    system: () => Promise.reject(new Error('not in a test')),
    cwd: home,
    signal,
    stdout: (text) => (out.stdout += text),
    stderr: (text) => (out.stderr += text),
    ...change,
  });
  daemon?.stop();
  await daemon?.ended;
  return { code, ...out };
}

describe('reviewloop', () => {
  it.each([
    [[], 'A command is missing'],
    [['dance'], 'Unknown command: dance'],
    [['doctor', 'x'], 'no arguments'],
    [['doctor', '--fast'], '--fast'],
    [['start', 'x'], 'only options'],
    [['start', '--max-iterations', '0'], 'a number from 1'],
    [['start', '--max-iterations', '1e3'], 'a number from 1'],
    [['start', '--repo'], '--repo'],
    [['start'], 'is no Git repository'],
    [['jobs', 'resume'], 'jobs resume <job>'],
    [['jobs', 'resume', 'a', 'b'], 'jobs resume <job>'],
    [['jobs', 'resume', 'job_1'], 'there is no job job_1'],
    [['jobs', 'patch', 'job_1'], '--output'],
    [['daemon', 'dance'], 'Unknown command: daemon dance'],
  ])('refuses %j with code 2', async (args, message) => {
    const { code, stdout, stderr } = await run(args);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain(message);
  });

  it('explains itself', async () => {
    expect(await run(['--help'])).toMatchObject({ code: 0, stderr: '' });
  });
});

describe('reviewloop doctor', () => {
  it('prints one JSON document, and returns 7 when something failed', async () => {
    const { code, stdout, stderr } = await run(['doctor', '--json']);
    expect(code).toBe(7);
    expect(stderr).toBe('');
    const report = JSON.parse(stdout) as { ok: boolean; items: { name: string; status: string }[] };
    expect(report.ok).toBe(false);
    const failed = report.items.filter(({ status }) => status === 'failed');
    expect(failed.map(({ name }) => name)).toEqual(expect.arrayContaining(['Codex', 'Claude']));
  });

  it('returns 6 when stopped', async () => {
    expect(await run(['doctor'], AbortSignal.abort())).toMatchObject({
      code: 6,
      stderr: 'Stopped.\n',
    });
  });

  it('is easy to read', () => {
    const items = [
      { name: 'Git', status: 'ok', message: '2.43.0', remedy: null },
      { name: 'Codex', status: 'failed', message: 'not logged in', remedy: 'Run: codex login' },
    ] as const;
    expect(formatReport({ ok: false, items })).toBe(
      [
        'ok       Git: 2.43.0',
        'FAILED   Codex: not logged in',
        '         -> Run: codex login',
        '',
        'Not ready. Correct what failed and run this again.',
        '',
      ].join('\n'),
    );
    expect(formatReport({ ok: true, items: [] })).toContain('Ready.');
  });
});

describe('reviewloop start', () => {
  const repository = (): string => {
    const repo = makeTmpRepo();
    repo.commit('one', { a: '1' });
    repo.git('switch', '--quiet', '--create', 'feature');
    repo.commit('two', { a: '2' });
    return repo.path;
  };

  it('does not start on its own when nobody can be asked', async () => {
    const cwd = repository();
    const { code, stdout, stderr } = await run(['start'], undefined, { cwd });
    expect(code).toBe(4);
    expect(stdout).toBe('');
    expect(stderr).toContain('will be sent to OpenAI and Anthropic');
    expect(stderr).toContain('add --accept-data-notice');
  });

  it('takes nothing but "yes" for an answer', async () => {
    const cwd = repository();
    for (const [reply, count] of [
      ['', 1],
      ['y', 1],
      ['no', 1],
      [' Yes ', 2],
    ] as const) {
      const asked: string[] = [];
      const ask = (question: string) => {
        asked.push(question);
        return Promise.resolve(asked.length === 1 ? reply : 'no');
      };
      // The second question is about the missing checks.
      expect((await run(['start'], undefined, { cwd, ask })).code).toBe(4);
      expect(asked).toHaveLength(count);
    }
  });

  it('refuses a branch that does not exist, and options in its place', async () => {
    const cwd = repository();
    for (const source of ['none', '--source=--upload-pack=x']) {
      const flag = source.startsWith('--') ? source : `--source=${source}`;
      expect((await run(['start', flag], undefined, { cwd })).code).toBe(2);
    }
  });
});
