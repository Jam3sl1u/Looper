import { describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { runCli } from '../src/cli.js';
import { formatReport } from '../src/commands/doctor.js';

async function run(args: readonly string[], signal = new AbortController().signal) {
  const home = makeTmpDir();
  const out = { stdout: '', stderr: '' };
  const code = await runCli(args, {
    // Without the last one, this would start the real programs.
    env: { PATH: process.env['PATH'], HOME: home, REVIEWLOOP_NO_PROVIDERS: '1' },
    home,
    signal,
    stdout: (text) => (out.stdout += text),
    stderr: (text) => (out.stderr += text),
  });
  return { code, ...out };
}

describe('reviewloop', () => {
  it.each([
    [[], 'A command is missing'],
    [['dance'], 'Unknown command: dance'],
    [['doctor', 'x'], 'no arguments'],
    [['doctor', '--fast'], '--fast'],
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
