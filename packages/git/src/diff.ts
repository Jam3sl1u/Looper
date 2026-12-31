import type { ChangedFile } from '@reviewloop/core/ports';
import { type Git, type GitPlace, splitZ } from './exec.js';

export const DIFF = ['diff-tree', '-r', '--no-ext-diff', '--no-textconv', '--no-color'];

const KINDS: Readonly<Record<string, ChangedFile['kind']>> = { A: 'added', D: 'deleted' };

export async function listChanges(
  git: Git,
  place: GitPlace,
  from: string,
  to: string,
): Promise<ChangedFile[]> {
  const { stdout } = await git.run(place, [
    ...DIFF,
    '-z',
    '--raw',
    '--numstat',
    '--no-renames',
    from,
    to,
  ]);
  const parts = splitZ(stdout);
  const kinds: [path: string, kind: ChangedFile['kind']][] = [];
  let at = 0;
  // First all files with their kind, then all files with their lines.
  for (; parts[at]?.startsWith(':') === true; at += 2) {
    kinds.push([parts[at + 1] ?? '', KINDS[parts[at]?.at(-1) ?? ''] ?? 'modified']);
  }
  const lines = new Map(
    parts.slice(at).map((part) => {
      const [added = '', removed = '', ...path] = part.split('\t');
      return [path.join('\t'), added === '-' ? null : Number(added) + Number(removed)];
    }),
  );
  return kinds.map(([path, kind]) => ({ path, kind, lines: lines.get(path) ?? null }));
}

/** A patch that `git apply` takes, with binary files. */
export const patchOf = (git: Git, place: GitPlace, from: string, to: string): Promise<Buffer> =>
  git
    .run(place, [...DIFF, '-p', '--binary', '--no-renames', '--full-index', from, to])
    .then(({ stdout }) => stdout);
