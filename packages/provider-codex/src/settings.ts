import type { ThreadOptions } from '@openai/codex-sdk';
import type { BillingMode } from '@reviewloop/contracts';
import type { AgentRunRequest } from '@reviewloop/core/ports';
import {
  BASE_VARIABLES,
  childEnv,
  type Environment,
  NETWORK_VARIABLES,
} from '@reviewloop/security';
import { readFileSync, realpathSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import type { CodexProgram } from './program.js';

/** Makes Codex ignore the user's own settings, which could change the model or add tools. */
export const LAUNCH_ARGS = { after: 'exec', args: ['--ignore-user-config', '--ignore-rules'] };
/** What the SDK asks the program before a run. */
export const SDK_PROBE = ['exec', '--help'];

/** The key is passed on only if the user chose to pay by it. */
export function codexEnv(
  source: Environment,
  billingMode: BillingMode,
  program: CodexProgram,
): Record<string, string> {
  const allow = [
    ...BASE_VARIABLES,
    ...NETWORK_VARIABLES,
    'CODEX_HOME',
    ...(billingMode === 'apiKey' ? ['CODEX_API_KEY'] : []),
  ];
  const path = [...program.pathDirs, source['PATH'] ?? ''].join(delimiter);
  return childEnv(source, { allow, set: { PATH: path } });
}

/**
 * Where Git keeps the data of this directory. For a worktree that is outside of it, and the
 * reviewer needs it for `git diff`.
 */
export function gitDirectories(workspace: string): string[] {
  try {
    const link = /^gitdir: (.+)$/m.exec(readFileSync(resolve(workspace, '.git'), 'utf8'))?.[1];
    if (link === undefined) return [];
    const own = realpathSync(resolve(workspace, link));
    const shared = readFileSync(resolve(own, 'commondir'), 'utf8').trim();
    return [realpathSync(resolve(own, shared)), own];
  } catch {
    return []; // An ordinary repository, with its data inside.
  }
}

// JSON strings are valid TOML strings, except for DEL.
const toml = (text: string): string => JSON.stringify(text).replaceAll('\x7f', '\\u007f');

/**
 * Raw overrides. The SDK's `config` field would change the names of the special paths.
 *
 * `sandboxMode` must not be set: it replaces this profile by one that can read the whole disk.
 */
export function configOverrides(options: {
  readonly billingMode: BillingMode;
  readonly readable: readonly string[];
}): string[] {
  const outside = options.readable.map((path) => `,${toml(path)}="read"`).join('');
  return [
    'project_doc_max_bytes=0',
    'default_permissions="reviewloop"',
    `permissions.reviewloop.filesystem={":minimal"="read",":workspace_roots"={"."="read"}${outside}}`,
    'permissions.reviewloop.network={enabled=false}',
    ...(options.billingMode === 'subscription' ? ['forced_login_method="chatgpt"'] : []),
  ];
}

export const threadOptions = (
  request: Pick<AgentRunRequest, 'model' | 'effort' | 'workspace'>,
): ThreadOptions => ({
  model: request.model,
  modelReasoningEffort: request.effort,
  workingDirectory: request.workspace,
  approvalPolicy: 'never',
  webSearchMode: 'disabled',
});
