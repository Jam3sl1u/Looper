import type { Place } from '@reviewloop/core/ports';
import * as fc from 'fast-check';
import { renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { makeWorld } from './world.js';

const at = (file: string, startLine: number | null, endLine = startLine): Place => ({
  file,
  startLine,
  endLine,
});
const numbered = (n: number): string =>
  Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('');

it('follows files and lines', async () => {
  const world = makeWorld({
    a: numbered(9),
    old: numbered(20),
    'odd "name\n': numbered(3),
    gone: 'x',
    link: 'x',
    same: 'x',
    bin: 'a\0b',
  });
  await world.prepare();
  const file = (name: string): string => join(world.path, name);
  // Two new lines after line 2, line 5 replaced, lines 7 and 8 removed.
  writeFileSync(file('a'), 'line 1\nline 2\nnew\nnew\nline 3\nline 4\nLINE 5\nline 6\nline 9\n');
  renameSync(file('old'), file('new'));
  writeFileSync(file('new'), `first\n${numbered(20)}`);
  writeFileSync(file('odd "name\n'), `first\n${numbered(3)}`);
  writeFileSync(file('bin'), 'b\0a');
  rmSync(file('gone'));
  rmSync(file('link'));
  symlinkSync('a', file('link'));
  writeFileSync(file('aaa'), '@@ -1 +1 @@\n');
  const { commit } = await world.checkpoint();
  const map = await world.workspace.locationMap(world.path, world.source, commit);

  expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => map(at('a', n))?.startLine ?? null)).toEqual([
    1,
    2,
    5,
    6,
    null,
    8,
    null,
    null,
    9,
  ]);
  expect(map(at('a', 2, 4))).toEqual(at('a', 2, 6));
  expect(map(at('a', 5, 8))).toEqual(at('a', 8, 8));
  expect(map(at('a', 7, 8))).toBeNull();
  expect(map({ file: 'a', startLine: 3, endLine: null })).toEqual({
    file: 'a',
    startLine: 5,
    endLine: null,
  });
  expect(map(at('old', 3))).toEqual(at('new', 4));
  expect(map(at('old', null))).toEqual(at('new', null));
  expect(map(at('odd "name\n', 1))).toEqual(at('odd "name\n', 2));
  expect(map(at('gone', 1))).toBeNull();
  expect(map(at('link', 1))).toBeNull();
  expect(map(at('same', 1))).toEqual(at('same', 1));
});

it('a line that is followed has the same text, whatever changed', async () => {
  const world = makeWorld({ a: '' });
  await world.prepare();
  const line = fc.constantFrom('a', 'b', '-- c', '++ d', 'diff --git x', '@@ -1 +1 @@', '');
  const text = fc.array(line, { maxLength: 12 });
  const save = async (lines: string[]): Promise<string> => {
    writeFileSync(join(world.path, 'a'), lines.map((l) => `${l}\n`).join(''));
    return (await world.workspace.snapshot(world.path)).tree;
  };
  await fc.assert(
    fc.property(text, text, async (before, after) => {
      const [from, to] = [await save(before), await save(after)];
      const map = await world.workspace.locationMap(world.path, from, to);
      const found = before.map((_, i) => map(at('a', i + 1))?.startLine ?? null);
      found.forEach((n, i) => {
        if (n !== null) expect(after[n - 1]).toBe(before[i]);
      });
      const kept = found.filter((n) => n !== null);
      expect(kept).toEqual([...kept].sort((a, b) => a - b));
      expect(new Set(kept).size).toBe(kept.length);
    }),
    { numRuns: 40 },
  );
});
