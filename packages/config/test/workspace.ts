import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { ConfigError, type ConfigErrorCode } from '../src/index.js';

export const REPO_ID = 'repo_01JFQ3Z8W5N4T6V7X9Y0ABCDEF';

/** A user config directory with the given files. `version: 1` is added to each. */
export function makeConfigDir(files: Record<string, string> = {}): string {
  const dir = makeTmpDir();
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), `version: 1\n${text}`);
  }
  return dir;
}

export function codeOf(run: () => unknown): ConfigErrorCode | 'no error' {
  try {
    run();
    return 'no error';
  } catch (error) {
    if (error instanceof ConfigError) return error.code;
    throw error;
  }
}

export const customProfile = (iterations: number): string => `description: Custom
agents:
${['initialReview', 'planning', 'implementation', 'followUp', 'finalVerification']
  .map(
    (role) =>
      `  ${role}: { provider: claude, model: custom-model, requestedModel: Custom, effort: low, prompt: p.md${
        role === 'finalVerification' ? ', policy: always' : ''
      } }`,
  )
  .join('\n')}
workflow: { maxIterations: ${iterations} }
`;
