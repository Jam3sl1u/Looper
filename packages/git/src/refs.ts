import { WorkspaceError } from '@reviewloop/core/ports';
import type { Git, GitPlace } from './exec.js';

/** The commit that a name stands for, or null. The name may come from anywhere. */
export async function findCommit(git: Git, place: GitPlace, ref: string): Promise<string | null> {
  // Git cannot be given a NUL character, and an empty name would stand for something else.
  if (ref === '' || ref.includes('\0')) return null;
  const { code, stdout } = await git.run(
    place,
    ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
    { allow: [1, 128] },
  );
  const commit = stdout.toString('utf8').trim();
  return code === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null;
}

/** The commits that both names stand for, and where their histories meet. */
export async function findMergeBase(
  git: Git,
  place: GitPlace,
  a: string,
  b: string,
): Promise<string | null> {
  const { stdout } = await git.run(place, ['merge-base', a, b], { allow: [1] });
  return stdout.toString('utf8').split('\n')[0] || null;
}

export interface NamedCommit {
  /**
   * The full name of a branch or tag, else the hash. It keeps its meaning when the user checks out
   * something else.
   */
  readonly ref: string;
  readonly commit: string;
}

export async function nameCommit(
  git: Git,
  place: GitPlace,
  ref: string,
): Promise<NamedCommit | null> {
  const commit = await findCommit(git, place, ref);
  if (commit === null) return null;
  const { stdout } = await git.run(
    place,
    ['rev-parse', '--verify', '--quiet', '--symbolic-full-name', '--end-of-options', ref],
    { allow: [1, 128] },
  );
  const name = stdout
    .toString('utf8')
    .split('\n')
    .find((line) => line.startsWith('refs/'));
  // An expression such as `main~1` has no name of its own.
  const isSame = name !== undefined && (await findCommit(git, place, name)) === commit;
  return { ref: isSame ? name : commit, commit };
}

const DEFAULT_BASES = ['refs/remotes/origin/HEAD', 'refs/heads/main', 'refs/heads/master'];

export async function findDefaultBase(git: Git, place: GitPlace): Promise<NamedCommit | null> {
  for (const ref of DEFAULT_BASES) {
    const found = await nameCommit(git, place, ref);
    if (found) return found;
  }
  return null;
}

export async function requireCommit(git: Git, place: GitPlace, ref: string): Promise<string> {
  const commit = await findCommit(git, place, ref);
  if (commit === null) throw new WorkspaceError('INVALID_REF', `there is no commit "${ref}"`);
  return commit;
}
