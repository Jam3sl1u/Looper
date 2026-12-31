import { answer } from '@reviewloop/provider-fake';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Behavior, fixAsPlanned, reportOf } from '../support/engine/agents.js';
import { canRunChecks, makeSlice } from '../support/slice.js';

/** Two tests: "old" fails while src/old.ts has KNOWN, "app" while src/app.ts has BREAK. */
const script = (report: string) => `
one() { if grep -q "$2" "$3"; then ${report}; code=1; fi; }
code=0
echo 1..2
one old KNOWN src/old.ts
one app BREAK src/app.ts
exit $code`;
const check = (report: string) =>
  `checks: [{ name: test, argv: ${JSON.stringify(['/bin/sh', '-c', script(report)])} }]`;
const NAMED = check('echo "not ok - $1"');
const UNNAMED = check('echo "something is wrong"');

const files = { 'src/old.ts': 'KNOWN\n', 'src/app.ts': 'BUG leak\n' };

/** The first fix breaks a test that passed before. */
function clumsy(): Behavior {
  let isFirst = true;
  return {
    implementation: (call) => {
      if (!isFirst) return undefined;
      isFirst = false;
      return {
        ...answer(reportOf(call)),
        edit: () => {
          fixAsPlanned(call);
          appendFileSync(join(call.request.workspace, 'src/app.ts'), 'BREAK\n');
        },
      };
    },
  };
}

describe.skipIf(!canRunChecks)('S07: a check that failed before the review', () => {
  it('is told apart from new failures, and needs the word of the user', async () => {
    const { job } = await makeSlice({ files, settings: NAMED }).start();
    expect(job).toMatchObject({
      state: 'AWAITING_APPROVAL',
      iteration: 1,
      checks: [{ name: 'test', outcome: 'FAILED', preExisting: true, comparison: 'precise' }],
    });
    expect(job.approvals).toMatchObject([{ kind: 'WAIVER' }]);
    expect(job.findings.map((f) => f.title)).toEqual(['leak']);
  });

  it('does not hide a test that a fix broke', async () => {
    const slice = makeSlice({ files, settings: NAMED, agents: clumsy() });
    const { job } = await slice.start();
    expect(job).toMatchObject({
      state: 'AWAITING_APPROVAL',
      iteration: 2,
      findings: [
        { title: 'leak', status: 'VERIFIED' },
        { title: 'Check "test" fails', status: 'VERIFIED' },
      ],
      checks: [{ outcome: 'FAILED', preExisting: true, comparison: 'precise' }],
    });
    expect(slice.show(job.branch, 'src/app.ts')).not.toContain('BREAK');
  });

  it('can hide one when its output names no tests, and then the report says so', async () => {
    const slice = makeSlice({ files, settings: UNNAMED, agents: clumsy() });
    const { job, code } = await slice.start();
    expect(code).toBe(4);
    expect(job).toMatchObject({
      iteration: 1,
      checks: [{ outcome: 'FAILED', preExisting: true, comparison: 'coarse' }],
    });
    const { stdout } = await slice.run(['jobs', 'resume', job.id]);
    expect(stdout).toContain('comparison: coarse');
  });
});

describe.skipIf(!canRunChecks)('S07: a check that passed before the review', () => {
  it('must pass again before the job is ready', async () => {
    const slice = makeSlice({
      files: { ...files, 'src/old.ts': 'fine\n' },
      settings: UNNAMED,
      agents: clumsy(),
    });
    const { job } = await slice.start();
    expect(job).toMatchObject({
      state: 'READY_TO_MERGE',
      iteration: 2,
      checks: [{ outcome: 'PASSED', preExisting: false, comparison: null }],
    });
  });
});
