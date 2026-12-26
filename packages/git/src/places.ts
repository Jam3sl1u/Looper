import type { MapPlace } from '@reviewloop/core/ports';
import { type Git, type GitPlace, splitZ } from './exec.js';

/** Lines that were replaced, as "from this line, this many" on both sides. */
interface Hunk {
  readonly start: number;
  readonly count: number;
  readonly newCount: number;
}
interface FileChange {
  /** Null if the file is gone. */
  readonly path: string | null;
  readonly hunks: readonly Hunk[];
}

function readHunks(patch: string): Hunk[] {
  return [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)].map(
    ([, start, count = '1', newCount = '1']) => {
      const lines = Number(count);
      // A pure addition is placed after a line. Nothing of the old version is replaced.
      return {
        start: Number(start) + (lines === 0 ? 1 : 0),
        count: lines,
        newCount: Number(newCount),
      };
    },
  );
}

/** Where a line is now, or null if it was removed or replaced. */
function mapLine(line: number, hunks: readonly Hunk[]): number | null {
  let shift = 0;
  for (const { start, count, newCount } of hunks) {
    if (line < start) break;
    if (line < start + count) return null;
    shift += newCount - count;
  }
  return line + shift;
}

/** The surviving part of a range, or null if nothing of it is left. */
function mapRange(first: number, last: number, hunks: readonly Hunk[]): [number, number] | null {
  let [start, end] = [first, last];
  let mapped = mapLine(start, hunks);
  while (mapped === null && start < end) mapped = mapLine((start += 1), hunks);
  if (mapped === null) return null;
  let mappedEnd = mapLine(end, hunks);
  while (mappedEnd === null) mappedEnd = mapLine((end -= 1), hunks);
  return [mapped, mappedEnd];
}

/** Follows places from one commit or tree to another, also through renamed files. */
export async function createPlaceMap(
  git: Git,
  place: GitPlace,
  from: string,
  to: string,
): Promise<MapPlace> {
  const common = ['diff-tree', '-r', '-M', '--no-ext-diff', '--no-textconv', '--no-color'];
  const { stdout } = await git.run(place, [...common, '-z', '--raw', from, to]);
  const patch = await git.text(place, [...common, '-p', '-U0', from, to]);
  // Lines of content start with "+", "-" or "\", so this is always the head of a file.
  const patches = patch.split(/^diff --git /m).slice(1);
  const parts = splitZ(stdout);
  const changes = new Map<string, FileChange>();
  for (let at = 0, i = 0; at < parts.length; i += 1) {
    const status = parts[at]?.split(' ').at(-1)?.[0];
    const [old = '', renamed] = [parts[at + 1], parts[at + 2]];
    at += status === 'R' ? 3 : 2;
    if (status === 'T') {
      // Now a link, or no longer one. Shown as two files, and no line of it is left.
      i += 1;
      changes.set(old, { path: null, hunks: [] });
    } else if (status !== 'A') {
      const path = status === 'D' ? null : status === 'R' ? (renamed ?? old) : old;
      changes.set(old, { path, hunks: readHunks(patches[i] ?? '') });
    }
  }
  return ({ file, startLine, endLine }) => {
    const change = changes.get(file);
    if (!change) return { file, startLine, endLine };
    if (change.path === null) return null;
    if (startLine === null) return { file: change.path, startLine, endLine };
    const range = mapRange(startLine, endLine ?? startLine, change.hunks);
    if (!range) return null;
    return { file: change.path, startLine: range[0], endLine: endLine === null ? null : range[1] };
  };
}
