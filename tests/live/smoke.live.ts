import { loadConfig, resolveAppPaths } from '@reviewloop/config';
import { createProviders } from '@reviewloop/runtime';
import { createRedactor, createSandboxRunner } from '@reviewloop/security';
import { homedir } from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { makeGreetingRepo } from './repo.js';
import { smoke, SMOKE_ROLES } from './smoke.js';

const { platform, env } = process;
const { configDir } = resolveAppPaths({ platform, home: homedir(), env });
const { config } = loadConfig({ configDir });
const sandbox = createSandboxRunner();
const providers = createProviders({
  env,
  sandbox,
  redactor: createRedactor(env),
  now: Date.now,
});
afterAll(() => sandbox.close());

describe('the real providers', () => {
  it.each(SMOKE_ROLES)('%s', async (role) => {
    const signal = AbortSignal.timeout(240_000);
    const workspace = makeGreetingRepo();
    const result = await smoke({ role, config, providers, workspace, signal });
    process.stdout.write(
      `\n${role}\n  billing    ${result.billing}\n  requested  ${result.requested}\n  served     ${result.served}\n  usage      ${result.usage}\n`,
    );
    expect(result.role).toBe(role);
  });
});
