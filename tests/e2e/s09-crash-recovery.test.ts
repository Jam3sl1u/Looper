import type { JobReport } from '@reviewloop/runtime';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CrashPoint } from '../support/engine/crash.js';
import { canRunChecks, makeSlice } from '../support/slice.js';

const file = (name: string) =>
  fileURLToPath(new URL(`../support/process/${name}`, import.meta.url));

/** Starts a review in a process that kills itself at this point. */
async function killedAt(slice: ReturnType<typeof makeSlice>, point: CrashPoint | 'notification') {
  const args = ['start', '--accept-data-notice'];
  const options = JSON.stringify({ args, home: slice.home, cwd: slice.repo.path, point });
  const child = spawn(
    process.execPath,
    [
      '--experimental-transform-types',
      '--no-warnings',
      '--import',
      file('hooks.mjs'),
      file('engine.ts'),
      options,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  const [, signal] = (await once(child, 'close')) as [number | null, string | null];
  expect(signal, stderr).toBe('SIGKILL');
}

/** Crash points of section 6 of the technical design. C8 cannot happen, and C10 is part of apply. */
const POINTS: [string, CrashPoint | 'notification'][] = [
  ['C1, after an attempt was stored', { name: 'provider.run', nth: 1, when: 'before' }],
  ['C2, after the worktree was made', { name: 'git.prepare', nth: 1, when: 'after' }],
  ['C3, after a review', { name: 'provider.run', nth: 1, when: 'after' }],
  ['C4, after files were changed', { name: 'provider.run', nth: 3, when: 'after' }],
  ['C5, after the commit', { name: 'git.checkpoint', nth: 1, when: 'after' }],
  ['C7, after a check ran', { name: 'checks.run', nth: 2, when: 'after' }],
  ['C9, while a notification is shown', 'notification'],
];

// C6, a commit of someone else, is in tests/engine/recovery.test.ts.
describe.skipIf(!canRunChecks)('S09: an engine that is killed', () => {
  it.each(POINTS)('at %s goes on where it was', async (_, point) => {
    const slice = makeSlice({ files: { 'src/app.ts': 'BUG leak\n' } });
    const source = slice.repo.git('rev-parse', 'feature');
    await killedAt(slice, point);

    // Another process with the same data. It does not wait for anything to run out.
    const listed = JSON.parse((await slice.run(['jobs', 'list', '--json'])).stdout) as {
      items: JobReport[];
    };
    const [job, ...others] = listed.items;
    expect(others).toEqual([]);
    if (point !== 'notification') expect(job?.state).not.toBe('READY_TO_MERGE');
    const { code, stdout } = await slice.run(['jobs', 'resume', job?.id ?? '', '--json']);
    expect(code, stdout).toBe(0);
    const ended = JSON.parse(stdout) as JobReport;
    expect(ended).toMatchObject({
      state: 'READY_TO_MERGE',
      iteration: 1,
      findings: [{ title: 'leak', status: 'VERIFIED' }],
      checks: [{ outcome: 'PASSED' }],
    });
    expect(slice.show(ended.branch, 'src/app.ts')).toBe('ok');
    // One commit, and nothing of the user has changed.
    expect(slice.repo.git('rev-list', '--count', `feature..${ended.branch ?? ''}`)).toBe('1');
    expect(slice.repo.git('rev-parse', 'feature')).toBe(source);
    expect(slice.repo.git('status', '--porcelain')).toBe('');
    expect(slice.notifications.filter((text) => text.includes('is ready'))).toHaveLength(1);
  });
});
