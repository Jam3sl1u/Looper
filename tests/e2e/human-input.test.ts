import { answer } from '@reviewloop/provider-fake';
import type { JobDetails } from '@reviewloop/contracts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fixAsPlanned, question, reportOf, reviewOf } from '../support/engine/agents.js';
import { canRunChecks, makeSlice } from '../support/slice.js';

const files = { 'src/app.ts': 'BUG leak\n' };
const parsed = (text: string) => JSON.parse(text) as JobDetails;

describe.skipIf(!canRunChecks)('the command line', () => {
  it('shows a question, takes the answer and goes on', async () => {
    const slice = makeSlice({
      files,
      agents: {
        initialReview: (call) =>
          call.nth === 1
            ? answer(reviewOf(call, { verdict: 'NEEDS_INPUT', questions: [question()] }))
            : undefined,
      },
    });
    const { job, code } = await slice.start();
    expect(code).toBe(4);
    await vi.waitFor(() => {
      expect(slice.notifications).toEqual([expect.stringContaining('has a question for you.')]);
    });
    const [asked] = job.questions;
    const id = asked?.id ?? '';

    const shown = await slice.run(['jobs', 'questions', job.id]);
    expect(shown.stdout).toContain(`${id}  How long may a token live?`);
    expect(shown.stdout).toContain('- short: An hour. Safer');
    expect((await slice.run(['jobs', 'answer', job.id, id])).code).toBe(2);
    expect((await slice.run(['jobs', 'answer', job.id, id, '--choice', 'never'])).code).toBe(2);
    expect((await slice.run(['jobs', 'answer', job.id, 'qst_1', '--answer', 'x'])).code).toBe(2);
    const answered = ['jobs', 'answer', job.id, id, '--choice', 'short'];
    expect(await slice.run(answered)).toMatchObject({ code: 0 });
    expect((await slice.run(answered)).code).toBe(5);

    expect(await slice.run(['jobs', 'resume', job.id])).toMatchObject({ code: 0 });
    await vi.waitFor(() => {
      expect(slice.notifications.at(-1)).toContain('is ready.');
    });
    const listed = await slice.run(['jobs', 'list']);
    expect(listed.stdout).toMatch(new RegExp(`^${job.id}  READY_TO_MERGE .*refs/heads/feature`));
    expect(await slice.run(['jobs', 'accept', job.id])).toMatchObject({ code: 0 });
    expect((await slice.run(['jobs', 'cancel', job.id])).code).toBe(5);
    expect((await slice.run(['jobs', 'status', job.id])).stdout).toContain('COMPLETED');
  });

  it('shows what needs an approval, and allows exactly that', async () => {
    const slice = makeSlice({
      files,
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            fixAsPlanned(call);
            if (call.nth === 1) writeFileSync(join(dir, 'other.ts'), 'surprise');
          },
        }),
      },
    });
    const { job } = await slice.start();
    const [approval] = job.approvals;
    const approve = ['jobs', 'approve', job.id, approval?.id ?? ''];
    const asked = await slice.run(approve);
    expect(asked.code).toBe(4);
    expect(asked.stderr).toContain('paths: ["other.ts"]');
    expect(asked.stderr).toContain(`--subject ${approval?.subjectHash ?? ''}`);
    expect((await slice.run([...approve, '--subject', 'f'.repeat(64)])).code).toBe(5);
    expect((await slice.run(approve, { ask: () => Promise.resolve('no') })).code).toBe(4);

    // Refused: the commit is undone on the real branch, and the next try starts from before it.
    const deny = ['jobs', 'deny', ...approve.slice(2), '--json'];
    expect(parsed((await slice.run(deny)).stdout)).toMatchObject({ reasonCode: 'APPROVAL_DENIED' });
    const { stdout, code } = await slice.run(['jobs', 'resume', job.id, '--json']);
    expect(code).toBe(0);
    const { branch } = parsed(stdout);
    expect(slice.show(branch, 'src/app.ts')).toBe('ok');
    expect(slice.repo.git('ls-tree', '-r', '--name-only', branch ?? '')).toBe('src/app.ts');
    expect(slice.repo.git('log', '--format=%s', `feature..${branch ?? ''}`)).not.toContain('\n');
  });

  it('gives more rounds when the user raises the limit', async () => {
    const slice = makeSlice({
      files: { 'src/app.ts': 'BUG one\nBUG two\n' },
      agents: {
        // Fixes one bug at a time, because it finds only the first one.
        initialReview: (call) => {
          const all = reviewOf(call);
          return answer({ ...all, findings: all.findings.slice(0, 1) });
        },
      },
    });
    const { job } = await slice.start('--max-iterations', '1');
    expect(job).toMatchObject({ state: 'BLOCKED', reasonCode: 'MAX_ITERATIONS' });
    const status = await slice.run(['jobs', 'status', job.id]);
    expect(status).toMatchObject({ code: 4 });
    expect(status.stdout).toContain(`jobs resume ${job.id} --raise-limit <number>`);
    const resume = ['jobs', 'resume', job.id];
    expect((await slice.run(resume)).code).not.toBe(0);
    expect((await slice.run([...resume, '--raise-limit', '1'])).code).toBe(5);
    expect((await slice.run([...resume, '--raise-limit', '3'])).code).toBe(0);
  });
});
