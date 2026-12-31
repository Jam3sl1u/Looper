import { WorkspaceError, type Workspace } from '@reviewloop/core/ports';
import { type Git, GitError, type GitPlace, splitZ } from './exec.js';
import { findCommit } from './refs.js';

type ApplyRequest = Parameters<Workspace['prepareApply']>[0];
type MoveRequest = Parameters<Workspace['moveBranch']>[0];

const IDENTITY = {
  GIT_AUTHOR_NAME: 'ReviewLoop',
  GIT_AUTHOR_EMAIL: 'reviewloop@localhost',
  GIT_COMMITTER_NAME: 'ReviewLoop',
  GIT_COMMITTER_EMAIL: 'reviewloop@localhost',
};

export async function prepareApply(git: Git, request: ApplyRequest): Promise<string> {
  const { rootPath, mode, target, sourceCommit, resultCommit, message } = request;
  if (mode === 'fast-forward') {
    if (target === sourceCommit) return resultCommit;
    throw new WorkspaceError(
      'TARGET_MOVED',
      'the target is not where the review started, so it cannot end at the reviewed content',
    );
  }
  // The same three trees with the history that we want: the change of the result, and nothing of
  // what the source branch did before.
  const commit = (tree: string, parent?: string): Promise<string> =>
    git.text(
      rootPath,
      ['commit-tree', ...(parent === undefined ? [] : ['-p', parent]), `${tree}^{tree}`],
      { input: `${message}\n`, env: IDENTITY },
    );
  const base = await commit(sourceCommit);
  const { code, stdout } = await git.run(
    rootPath,
    [
      'merge-tree',
      '--write-tree',
      '--no-messages',
      '--name-only',
      '-z',
      await commit(target, base),
      await commit(resultCommit, base),
    ],
    { allow: [1] },
  );
  const [tree = '', ...files] = splitZ(stdout);
  if (code !== 0) {
    const named = files.filter((file) => file !== '').join(', ');
    throw new WorkspaceError('CONFLICT', `both sides changed: ${named}`);
  }
  return git.text(rootPath, ['commit-tree', '-p', target, tree], {
    input: `${message}\n`,
    env: IDENTITY,
  });
}

/** The checkout that has a branch checked out, or null. */
async function findCheckout(git: Git, rootPath: string, ref: string): Promise<string | null> {
  const { stdout } = await git.run(rootPath, ['worktree', 'list', '--porcelain', '-z']);
  let path: string | null = null;
  for (const line of splitZ(stdout)) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length);
    else if (line === `branch ${ref}`) return path;
  }
  return null;
}

const requireAt = async (git: Git, place: GitPlace, ref: string, commit: string): Promise<void> => {
  if ((await findCommit(git, place, ref)) !== commit) {
    throw new WorkspaceError('TARGET_MOVED', `${ref} has moved`);
  }
};

export async function moveBranch(
  git: Git,
  { rootPath, ref, from, to }: MoveRequest,
): Promise<void> {
  await requireAt(git, rootPath, ref, from);
  const checkout = await findCheckout(git, rootPath, ref);
  if (checkout === null) {
    try {
      await git.run(rootPath, ['update-ref', '-m', 'reviewloop: apply', ref, to, from]);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      throw new WorkspaceError('TARGET_MOVED', `${ref} has moved`, { cause: error });
    }
    return;
  }
  const { stdout } = await git.run(checkout, [
    'status',
    '-z',
    '--porcelain',
    '--untracked-files=no',
  ]);
  if (stdout.length > 0) {
    throw new WorkspaceError(
      'WORKSPACE_DIRTY',
      `${checkout} has changes that are not committed. Commit or stash them first`,
    );
  }
  try {
    await git.run(checkout, ['merge', '--ff-only', '--quiet', to]);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    // Such as a new file of the user in the way. Git checks that before it changes anything.
    const why = error.stderr.trim().split('\n')[0] ?? '';
    throw new WorkspaceError('WORKSPACE_DIRTY', `Git refused: ${why}`, { cause: error });
  }
  await requireAt(git, rootPath, ref, to);
}
