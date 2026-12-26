import { join } from 'node:path';
import { AgentRole, idSchema } from '@reviewloop/contracts';
import { sha256 } from '../canonical.js';
import { ConfigError } from '../error.js';
import { BUILTIN_PROMPT_ROOT, readSmallFile } from '../files.js';
import type { EffectiveConfig } from '../schema.js';
import { checkTemplate } from './template.js';

export interface PromptFile {
  /** The role it is for, or `constraints`. */
  readonly name: AgentRole | 'constraints';
  /** Where it was found, for people. */
  readonly source: string;
  readonly content: string;
  readonly sha256: string;
}
export type PromptSet = Readonly<Record<PromptFile['name'], PromptFile>>;

const CONSTRAINTS = 'prompts/shared-constraints.md';

const fail = (code: 'PROMPT_NOT_FOUND' | 'INVALID_PROMPT', source: string, message: string) =>
  new ConfigError(code, [{ source, path: '', line: null, message }]);

function decode(bytes: Buffer, path: string): string {
  let text: string;
  try {
    // Keeps a byte order mark, because prompts are passed on unchanged.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw fail('INVALID_PROMPT', path, 'is not UTF-8 text');
  }
  if (text.trim() === '') throw fail('INVALID_PROMPT', path, 'is empty');
  return text;
}

/**
 * Finds the prompt of every role: the user's file for this repository, the user's file, then the
 * built-in one. The mandatory rules always come from the built-in file. Nothing is read from the
 * reviewed repository.
 */
export function loadPrompts(input: {
  readonly configDir: string;
  readonly agents: EffectiveConfig['agents'];
  readonly repositoryId?: string | undefined;
  /** Directory that holds the built-in `prompts/`. */
  readonly builtinRoot?: string | undefined;
}): PromptSet {
  const { configDir, agents, repositoryId, builtinRoot = BUILTIN_PROMPT_ROOT } = input;
  if (repositoryId !== undefined && !idSchema('repository').safeParse(repositoryId).success) {
    throw fail('PROMPT_NOT_FOUND', 'repository', 'must be a repository ID');
  }
  const load = (name: PromptFile['name'], path: string, dirs: readonly string[]): PromptFile => {
    for (const dir of dirs) {
      const source = join(dir, path);
      const bytes = readSmallFile(source);
      if (bytes === undefined) continue;
      const content = decode(bytes, source);
      if (name !== 'constraints') checkTemplate(content, source);
      return { name, source, content, sha256: sha256(content) };
    }
    throw fail('PROMPT_NOT_FOUND', path, 'this prompt file does not exist');
  };

  const own = [
    ...(repositoryId === undefined ? [] : [join(configDir, 'repos', repositoryId)]),
    configDir,
  ];
  return {
    ...(Object.fromEntries(
      AgentRole.options.map((role) => {
        const path = agents[role].prompt;
        const dirs = path.startsWith('prompts/') ? [...own, builtinRoot] : own;
        return [role, load(role, path, dirs)];
      }),
    ) as Record<AgentRole, PromptFile>),
    constraints: load('constraints', CONSTRAINTS, [builtinRoot]),
  };
}
