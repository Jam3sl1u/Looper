import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);

it('every threat in SECURITY.md names tests that exist', () => {
  const rows =
    readFileSync(new URL('docs/SECURITY.md', root), 'utf8').match(/^\| S\d+ .*$/gm) ?? [];
  expect(rows).toHaveLength(14);
  for (const row of rows) {
    const files = [...(row.split('|').at(-2) ?? '').matchAll(/`([^`]+)`/g)].map(
      ([, file]) => file ?? '',
    );
    expect(files, row).not.toEqual([]);
    expect(files.filter((file) => !existsSync(new URL(file, root)))).toEqual([]);
  }
});
