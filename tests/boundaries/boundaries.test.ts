import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cruise, type ICruiseOptions } from 'dependency-cruiser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

interface CruiserConfig {
  forbidden: NonNullable<NonNullable<ICruiseOptions['ruleSet']>['forbidden']>;
  options: ICruiseOptions;
}
const config = createRequire(import.meta.url)('../../.dependency-cruiser.cjs') as CruiserConfig;

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'reviewloop-boundaries-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Runs the real rules on a generated tree and returns the names of the broken ones. */
async function violations(files: Record<string, string>): Promise<string[]> {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const { output } = await cruise(['.'], {
    ...config.options,
    baseDir: root,
    validate: true,
    ruleSet: { forbidden: config.forbidden },
  });
  if (typeof output === 'string') throw new Error('expected a cruise result');
  return [...new Set(output.summary.violations.map((v) => v.rule.name))].sort();
}

const empty = 'export const x = 1;\n';

describe('import boundaries', () => {
  it('allows an import listed in the table', async () => {
    expect(
      await violations({
        'packages/core/src/index.ts': `export { x } from '../../contracts/src/index.js';`,
        'packages/contracts/src/index.ts': empty,
      }),
    ).toEqual([]);
  });

  it('stops core from importing an adapter', async () => {
    expect(
      await violations({
        'packages/core/src/index.ts': `export { x } from '../../storage/src/index.js';`,
        'packages/storage/src/index.ts': empty,
      }),
    ).toEqual(['may-import:packages/core']);
  });

  it('stops a type-only import too', async () => {
    expect(
      await violations({
        'packages/core/src/index.ts': `import type { T } from '../../storage/src/index.js';\nexport const y = (t: T): T => t;`,
        'packages/storage/src/index.ts': 'export type T = 1;',
      }),
    ).toEqual(['may-import:packages/core']);
  });

  it('stops a client from importing the engine', async () => {
    expect(
      await violations({
        'apps/cli/src/index.ts': `export { x } from '../../../packages/core/src/index.js';`,
        'packages/core/src/index.ts': empty,
      }),
    ).toEqual(['may-import:apps/cli']);
  });

  it('lets an adapter import the ports of core and nothing else from it', async () => {
    const files = {
      'packages/core/src/ports/index.ts': empty,
      'packages/core/src/engine.ts': empty,
      'packages/storage/src/index.ts': `export { x } from '../../core/src/ports/index.js';`,
    };
    expect(await violations(files)).toEqual([]);
    expect(
      await violations({
        ...files,
        'packages/storage/src/index.ts': `export { x } from '../../core/src/engine.js';`,
      }),
    ).toEqual(['may-import:packages/storage']);
  });

  it('rejects a package that is not in the table', async () => {
    expect(
      await violations({
        'packages/helpers/src/index.ts': `export { x } from './x.js';`,
        'packages/helpers/src/x.ts': empty,
      }),
    ).toEqual(['unlisted-package']);
  });

  it('rejects a cycle', async () => {
    expect(
      await violations({
        'packages/core/src/a.ts': `import { b } from './b.js';\nexport const a = (): unknown => b;`,
        'packages/core/src/b.ts': `import { a } from './a.js';\nexport const b = (): unknown => a;`,
      }),
    ).toEqual(['no-circular']);
  });

  it('keeps the database driver inside storage', async () => {
    const source = `import Database from 'better-sqlite3';\nexport const db = Database;`;
    expect(await violations({ 'packages/config/src/index.ts': source })).toContain(
      'restricted-module:better-sqlite3',
    );
  });

  it('keeps test code out of source', async () => {
    expect(
      await violations({
        'packages/core/src/index.ts': `export { x } from '../../../tests/support/x.js';`,
        'tests/support/x.ts': empty,
      }),
    ).toEqual(['source-must-not-import-tests']);
  });
});
