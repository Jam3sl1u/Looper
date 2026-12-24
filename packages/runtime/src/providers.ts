import type { ProviderId } from '@reviewloop/contracts';
import type { ProviderAdapter } from '@reviewloop/core/ports';
import { createClaudeAdapter } from '@reviewloop/provider-claude';
import { createCodexAdapter } from '@reviewloop/provider-codex';
import type { Environment, Redactor, SandboxRunner } from '@reviewloop/security';

/** The real providers. Nothing starts until one is used. */
export function createProviders(deps: {
  readonly env: Environment;
  readonly sandbox: SandboxRunner;
  readonly redactor: Redactor;
  readonly now: () => number;
}): Record<Exclude<ProviderId, 'fake'>, ProviderAdapter> {
  const { env, sandbox, now } = deps;
  const { redact } = deps.redactor;
  return {
    codex: createCodexAdapter({ env, redact, now }),
    claude: createClaudeAdapter({ env, redact, now, sandbox }),
  };
}
