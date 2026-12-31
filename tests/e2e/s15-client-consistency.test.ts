import { answer } from '@reviewloop/provider-fake';
import type { JobDetails } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import {
  type Entry,
  findingText,
  jobEntry,
  partsOf,
} from '../../apps/vscode-extension/src/view.js';
import { question, reviewOf } from '../support/engine/agents.js';
import { canRunChecks, makeSlice } from '../support/slice.js';

/**
 * The plugin for JetBrains is tested with these files, in its own build: it must read these answers
 * and show the same tree. After a change of the API, write them again with
 * `pnpm vitest run s15 --update`.
 */
const RECORDED = '../../apps/jetbrains-plugin/src/test/resources/recorded';

type Slice = ReturnType<typeof makeSlice>;

/** Without everything that is different each time. */
function stable(slice: Slice, value: unknown): string {
  const ids = new Map<string, string>();
  const numbered = (kind: string) => (id: string) => {
    const known = ids.get(id) ?? `${kind}${ids.size + 1}`;
    ids.set(id, known);
    return known;
  };
  return `${JSON.stringify(value, null, 2)
    .replaceAll(slice.repo.path, '/home/me/app')
    .replaceAll(slice.dataDir, '/home/me/.local/share/reviewloop')
    .replaceAll(slice.home, '/home/me')
    .replaceAll(slice.repo.path.split('/').at(-1) ?? '', 'app')
    .replace(/\b[0-9A-Z]{26}\b|(?<=_)[0-9A-Z]{26}\b/g, numbered('ID'))
    .replace(/\b[0-9a-f]{64}\b/g, numbered('hash'))
    .replace(/\b[0-9a-f]{40}\b/g, numbered('commit'))
    .replace(/("(?:\w+At|\w+Ms|lastSeq|seq)": )\d+/g, '$11')}\n`;
}

const rowsOf = (entries: readonly Entry[], depth = 1): string[] =>
  entries.flatMap(({ label, description, children }) => [
    `${'  '.repeat(depth)}${label} | ${description ?? ''}`,
    ...rowsOf(children ?? [], depth + 1),
  ]);

/** What each client says about a job. */
async function compare(slice: Slice, id: string, name: string): Promise<JobDetails> {
  const cli = await slice.run(['jobs', 'status', id, '--json']);
  const job = await slice.client.get(id);
  expect(JSON.parse(cli.stdout)).toEqual(job);
  const changes = job.resultCommit === null ? null : await slice.client.changes(id);
  const { label, description } = jobEntry(job);
  const tree = [`${label} | ${description ?? ''}`, ...rowsOf(partsOf(job, changes))];
  const findings = job.findings.map((finding) => findingText(job, finding.id));
  const recorded = stable(slice, { job, changes, shown: { tree, findings } });
  await expect(recorded).toMatchFileSnapshot(`${RECORDED}/${name}.json`);
  return job;
}

describe.skipIf(!canRunChecks)('S15: every client shows the same', () => {
  it('question, answer, findings, checks, changes and completion', async () => {
    const slice = makeSlice({
      files: { 'src/app.ts': 'one\nBUG leak\n' },
      agents: {
        initialReview: (call) =>
          call.nth === 1
            ? answer(reviewOf(call, { verdict: 'NEEDS_INPUT', questions: [question()] }))
            : undefined,
      },
    });
    const { job } = await slice.start();
    const asked = await compare(slice, job.id, 'question');
    expect(asked.state).toBe('AWAITING_HUMAN_INPUT');

    await slice.client.answer(job.id, asked.questions[0]?.id ?? '', { choiceId: 'short' });
    await slice.run(['jobs', 'follow', job.id]);
    const ready = await compare(slice, job.id, 'ready');
    expect(ready.state).toBe('READY_TO_MERGE');

    expect((await slice.run(['jobs', 'apply', job.id, '--yes'])).code).toBe(0);
    expect((await compare(slice, job.id, 'completed')).state).toBe('COMPLETED');
  });
});
