import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export type ResolvedPath =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string };

const refuse = (reason: string): ResolvedPath => ({ ok: false, reason });
// Some file systems ignore these characters in names.
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu;

const isGitData = (path: string): boolean =>
  path.split(sep).some((part) => part.replace(INVISIBLE, '').toLowerCase() === '.git');

/** Whether a path is this directory or inside it. Both must be resolved already. */
export function isInside(root: string, path: string): boolean {
  const way = relative(root, path);
  return way === '' || (way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way));
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The real path, also of a file that does not exist yet: then of its deepest existing parent. */
function realPath(path: string): string | undefined {
  const missing: string[] = [];
  let existing = path;
  for (;;) {
    try {
      return join(realpathSync.native(existing), ...missing);
    } catch {
      // It exists but leads nowhere, such as a link to a missing file. Writing would follow it.
      if (exists(existing) || dirname(existing) === existing) return undefined;
      missing.unshift(basename(existing));
      existing = dirname(existing);
    }
  }
}

/**
 * Decides whether an agent may use a path. Links are followed first, so a link cannot lead out of
 * `root`. Git's own data is never allowed. This is a check of the request; the sandbox is what
 * holds if the files change afterwards.
 */
export function resolveInside(root: string, path: string): ResolvedPath {
  if (path === '' || path.includes('\0')) return refuse('the path is not valid');
  const realRoot = realpathSync.native(root);
  const target = realPath(resolve(realRoot, path));
  if (target === undefined) return refuse('the path cannot be resolved');
  if (!isInside(realRoot, target)) return refuse('the path is outside the repository');
  const asGiven = relative(realRoot, resolve(realRoot, path));
  if (isGitData(relative(realRoot, target)) || isGitData(asGiven)) {
    return refuse("the path belongs to Git's data");
  }
  return { ok: true, path: target };
}

/** Why a search pattern may not be used, or null. Patterns are relative to an allowed directory. */
export function globProblem(pattern: string): string | null {
  if (/(^|[{,(|!])\s*[/~]/.test(pattern) || pattern.includes('\0') || /^[A-Za-z]:/.test(pattern)) {
    return 'the pattern must be relative';
  }
  // Without brackets, `{.,}./x` and `[.]./x` show what they stand for.
  const plain = pattern.replace(/[{}[\](),|\\!?*+@]/g, '');
  return plain.split('/').includes('..') || pattern.split(/[/{},()|]/).includes('..')
    ? 'the pattern must not lead upwards'
    : null;
}
