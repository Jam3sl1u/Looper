import { answer } from '@reviewloop/provider-fake';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { reportOf } from '../support/engine/agents.js';
import { canRunChecks, CHECK, makeSlice } from '../support/slice.js';

it.skipIf(!canRunChecks)(
  'a job goes on for 20 rounds, if the user allows that',
  { timeout: 180_000 },
  async () => {
    const slice = makeSlice({
      files: { 'src/app.ts': 'BUG n0\n' },
      settings: `${CHECK}\nworkflow: { maxIterations: 20 }`,
      agents: {
        implementation: (call) => ({
          ...answer(reportOf(call)),
          edit: (dir) => {
            writeFileSync(join(dir, 'src/app.ts'), call.nth < 20 ? `BUG n${call.nth}\n` : 'ok');
          },
        }),
      },
    });
    const { job } = await slice.start();
    expect(job).toMatchObject({ state: 'READY_TO_MERGE', iteration: 20 });
    expect(job.findings).toHaveLength(20);
    expect(slice.repo.git('rev-list', '--count', `feature..${job.branch ?? ''}`)).toBe('20');
  },
);
