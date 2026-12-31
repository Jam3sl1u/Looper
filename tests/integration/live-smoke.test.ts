import { loadConfig } from '@reviewloop/config';
import { answer } from '@reviewloop/provider-fake';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeGreetingRepo } from '../live/repo.js';
import { smoke, SMOKE_ROLES } from '../live/smoke.js';
import { makeRealProviders } from '../support/providers/real.js';
import { makeTmpDir } from '../support/tmp-dir.js';

const REVIEW = {
  schemaVersion: '1.0',
  verdict: 'READY_TO_MERGE',
  reviewedCommit: '0',
  reviewedContentHash: '0',
  summary: 'Hello world',
  findings: [],
  previousFindings: [],
  questions: [],
};
const REPORTS = {
  initialReview: REVIEW,
  followUp: REVIEW,
  finalVerification: REVIEW,
  planning: { schemaVersion: '1.0', dispositions: [], targets: [], questions: [] },
  implementation: {
    schemaVersion: '1.0',
    outcome: 'DONE',
    addressed: [],
    changedFiles: ['greeting.txt'],
    testsAdded: [],
    deviations: [],
    remaining: [],
    questions: [],
  },
};

// The live test cannot run here, so at least its own code is tried with programs that pretend.
describe('the live smoke test', () => {
  const prepare = (edits = true) => {
    const { config } = loadConfig({ configDir: makeTmpDir() });
    const models = (provider: string) =>
      Object.values(config.agents)
        .filter((agent) => agent.provider === provider)
        .map((agent) => agent.model);
    const { providers } = makeRealProviders({
      codex: { models: models('codex') },
      claude: { models: models('claude') },
      script: ({ request }) => ({
        ...answer(REPORTS[request.role]),
        edit: (dir) => {
          if (request.role === 'implementation' && edits) {
            writeFileSync(join(dir, 'greeting.txt'), 'Goodbye world\n');
          }
        },
      }),
    });
    const signal = new AbortController().signal;
    return { config, providers, workspace: makeGreetingRepo(), signal };
  };

  it.each(SMOKE_ROLES)('works for %s', async (role) => {
    const options = prepare();
    const result = await smoke({ ...options, role });
    expect(result).toMatchObject({ role, billing: 'subscription' });
    expect(result.usage).toContain('in,');
  });

  it('fails when the implementer changed nothing', async () => {
    await expect(smoke({ ...prepare(false), role: 'implementation' })).rejects.toThrow('greeting');
  });

  it.each([{}, { REVIEWLOOP_LIVE: '1' }])('does not start without being asked, %j', (env) => {
    const { status, stdout } = spawnSync(process.execPath, ['tests/live/start.mjs'], {
      env: { PATH: process.env['PATH'], ...env },
      encoding: 'utf8',
    });
    expect(status).toBe(2);
    expect(stdout).toBe('');
  });
});
