import type { JobDetails } from '@reviewloop/contracts';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { CrashPoint } from '../support/engine/crash.js';
import { canRunChecks, makeSlice } from '../support/slice.js';

const file = (name: string) =>
  fileURLToPath(new URL(`../support/process/${name}`, import.meta.url));

/** Starts a review with a daemon that kills itself at this point. */
async function killedAt(slice: ReturnType<typeof makeSlice>, point: CrashPoint | 'notification') {
  const options = JSON.stringify({ home: slice.home, point });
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
  const closed = once(child, 'close') as Promise<[number | null, string | null]>;
  // The command line waits for a daemon that somebody else starts, and says when it is gone.
  const launch = () => Promise.resolve();
  const started = await slice.run(['start', '--accept-data-notice'], { launch });
  expect((await closed)[1], stderr).toBe('SIGKILL');
  // The review was over before a notification, but the daemon may end before that was read.
  expect(point === 'notification' ? [0, 3] : [3], started.stderr).toContain(started.code);
}

/** Crash points of section 6 of the technical design. C8 cannot happen, and C10 is in s16-apply.test.ts. */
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
      items: JobDetails[];
    };
    const [job, ...others] = listed.items;
    expect(others).toEqual([]);
    if (point !== 'notification') expect(job?.state).not.toBe('READY_TO_MERGE');
    const { code, stdout } = await slice.run(['jobs', 'resume', job?.id ?? '', '--json']);
    expect(code, stdout).toBe(0);
    const ended = JSON.parse(stdout) as JobDetails;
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
    await vi.waitFor(() => {
      expect(slice.notifications.filter((text) => text.includes('is ready'))).toHaveLength(1);
    }, 15_000);
  });
});
