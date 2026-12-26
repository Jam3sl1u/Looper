import { canonicalJson, sha256 } from '../canonical.js';
import type { ResolvedConfig } from '../load.js';
import type { PromptFile, PromptSet } from './load.js';

export interface FrozenJobConfig {
  readonly profile: string;
  /** What `hash` covers. Store this text, so that the hash can be checked later. */
  readonly json: string;
  readonly hash: string;
  readonly prompts: readonly PromptFile[];
}

/**
 * Fixes everything a job depends on when it is created. The hash covers the settings, the commands
 * the repository proposes and the text of every prompt, so a result is never reused under others.
 */
export function freezeJobConfig(
  { config, proposals }: Pick<ResolvedConfig, 'config' | 'proposals'>,
  prompts: PromptSet,
): FrozenJobConfig {
  const files = Object.values(prompts);
  const json = canonicalJson({
    config,
    proposals,
    prompts: Object.fromEntries(files.map((file) => [file.name, file.sha256])),
  });
  return { profile: config.profile, json, hash: sha256(json), prompts: files };
}
