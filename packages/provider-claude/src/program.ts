import { ProviderError } from '@reviewloop/core/ports';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** Finds the program that belongs to the SDK. One that the user installed is never used. */
export function findClaude(env: NodeJS.ProcessEnv = process.env): string {
  if (env['REVIEWLOOP_NO_PROVIDERS'] === '1') {
    throw new ProviderError('CAPABILITY_MISSING', 'provider programs are disabled here');
  }
  const fromSdk = createRequire(
    createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'),
  );
  const name = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  for (const candidate of [name, `${name}-musl`]) {
    try {
      const program = join(dirname(fromSdk.resolve(`${candidate}/package.json`)), 'claude');
      if (existsSync(program)) return realpathSync(program);
    } catch {
      // Not installed for this platform.
    }
  }
  throw new ProviderError('CAPABILITY_MISSING', 'the Claude program is not installed');
}
