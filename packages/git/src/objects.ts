import { type Git, type GitPlace, splitZ } from './exec.js';

export interface TreeEntry {
  readonly mode: string;
  readonly hash: string;
  readonly path: string;
}
export const SUBMODULE = '160000';
const isRegularFile = ({ mode }: TreeEntry): boolean => mode === '100644' || mode === '100755';

/** Every file of a commit or tree, or those with the given paths. */
export async function listFiles(
  git: Git,
  place: GitPlace,
  tree: string,
  paths?: readonly string[],
): Promise<TreeEntry[]> {
  if (paths?.length === 0) return [];
  const args = ['ls-tree', '-r', '-z', '--full-tree', tree];
  const { stdout } = await git.run(place, paths ? [...args, '--', ...paths] : args);
  return splitZ(stdout).map((line) => {
    const tab = line.indexOf('\t');
    const [mode = '', , hash = ''] = line.slice(0, tab).split(' ');
    return { mode, hash, path: line.slice(tab + 1) };
  });
}

/** Larger files are treated like binary ones: nobody reads them as text. */
const MAX_TEXT_BYTES = 1024 * 1024;

function toText(bytes: Buffer): string | null {
  if (bytes.length > MAX_TEXT_BYTES || bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Text of files by path. Those that are not small regular text files are left out. */
export async function readTexts(
  git: Git,
  place: GitPlace,
  entries: readonly TreeEntry[],
): Promise<Map<string, string>> {
  const files = entries.filter(isRegularFile);
  if (files.length === 0) return new Map();
  const hashes = [...new Set(files.map((f) => f.hash))];
  const sizes = await git.text(place, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
    input: `${hashes.join('\n')}\n`,
  });
  const small = sizes
    .split('\n')
    .map((line) => line.split(' '))
    .filter(([, size]) => Number(size) <= MAX_TEXT_BYTES)
    .map(([hash = '']) => hash);
  if (small.length === 0) return new Map();
  const { stdout } = await git.run(place, ['cat-file', '--batch'], {
    input: `${small.join('\n')}\n`,
  });
  // For each object: "<hash> <type> <size>", a line break, the content, a line break.
  const texts = new Map<string, string | null>();
  let at = 0;
  while (at < stdout.length) {
    const end = stdout.indexOf(10, at);
    const [hash = '', , size] = stdout.toString('latin1', at, end).split(' ');
    const next = end + 1 + Number(size);
    texts.set(hash, toText(stdout.subarray(end + 1, next)));
    at = next + 1;
  }
  return new Map(
    files.flatMap(({ path, hash }) => {
      const text = texts.get(hash);
      return typeof text === 'string' ? [[path, text] as const] : [];
    }),
  );
}
