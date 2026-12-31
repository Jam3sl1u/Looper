import { ProviderError } from '@reviewloop/core/ports';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export interface CodexProgram {
  /** The command and its first arguments. */
  readonly command: readonly string[];
  /** Directory of the program. Its own sandbox must be able to read it. */
  readonly root: string;
  /** Directories with helper programs, for `PATH`. */
  readonly pathDirs: readonly string[];
}

/** Finds the program that belongs to the SDK. A Codex that the user installed is never used. */
export function findCodex(env: NodeJS.ProcessEnv = process.env): CodexProgram {
  if (env['REVIEWLOOP_NO_PROVIDERS'] === '1') {
    throw new ProviderError('CAPABILITY_MISSING', 'provider programs are disabled here');
  }
  try {
    const main = createRequire(import.meta.url).resolve('@openai/codex/package.json');
    const platform = `@openai/codex-${process.platform}-${process.arch}/package.json`;
    const vendor = join(dirname(createRequire(main).resolve(platform)), 'vendor');
    for (const target of readdirSync(vendor)) {
      const root = realpathSync(join(vendor, target));
      const program = join(root, 'bin', 'codex');
      if (!existsSync(program)) continue;
      return { command: [program], root, pathDirs: [join(root, 'codex-path')].filter(existsSync) };
    }
  } catch {
    // Not installed for this platform.
  }
  throw new ProviderError('CAPABILITY_MISSING', 'the Codex program is not installed');
}
