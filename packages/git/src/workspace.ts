import {
  type ChangedFile,
  type Snapshot,
  type Workspace,
  WorkspaceError,
} from '@reviewloop/core/ports';
import type { Environment } from '@reviewloop/security';
import { mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createGit, type Git, GitError, type GitPlace, splitZ } from './exec.js';
import { listFiles, readTexts, SUBMODULE } from './objects.js';
import { createPlaceMap } from './places.js';
import { locateRepository, requireMergeBase } from './preflight.js';
import { openWorktree, type OwnWorktree } from './record.js';
import { findCommit, requireCommit } from './refs.js';
import { prepareWorktree } from './worktree.js';

const AUTHOR = { NAME: 'ReviewLoop', EMAIL: 'reviewloop@localhost' };
const IDENTITY = Object.fromEntries(
  ['AUTHOR', 'COMMITTER'].flatMap((who) =>
    Object.entries(AUTHOR).map(([what, value]) => [`GIT_${who}_${what}`, value]),
  ),
);
const ATTEMPT = 'ReviewLoop-Attempt';
const DIFF = ['diff-tree', '-r', '--no-ext-diff', '--no-textconv', '--no-color'];
/** Older than any command of ours can be while the engine starts another one. */
const STALE_LOCK_MS = 5000;
const MAX_PATHS = 500;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A killed Git leaves its lock. Only we use this worktree, so an old one has no owner. */
async function clearStaleLock({ place }: OwnWorktree): Promise<void> {
  const lock = join(place.gitDir, 'index.lock');
  for (;;) {
    const stat = statSync(lock, { throwIfNoEntry: false });
    if (!stat) return;
    if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
      rmSync(lock, { force: true });
      return;
    }
    await pause(100);
  }
}

interface Commit {
  readonly tree: string;
  readonly parent: string | null;
  readonly attemptId: string | null;
}

async function readCommit(git: Git, place: GitPlace, commit: string): Promise<Commit> {
  const text = await git.text(place, ['cat-file', 'commit', commit]);
  const end = text.indexOf('\n\n');
  const [head, message] = [text.slice(0, end), text.slice(end + 2)];
  const field = (name: string): string | null =>
    new RegExp(`^${name} (\\S+)$`, 'm').exec(head)?.[1] ?? null;
  const isOurs = head.includes(`\nauthor ${AUTHOR.NAME} <${AUTHOR.EMAIL}> `);
  const trailer = new RegExp(`^${ATTEMPT}: (\\S+)$`, 'm').exec(message)?.[1] ?? null;
  return { tree: field('tree') ?? '', parent: field('parent'), attemptId: isOurs ? trailer : null };
}

/** Puts every file in the index, new ones too and ignored ones not, and returns the tree. */
async function writeTree(git: Git, place: GitPlace): Promise<string> {
  const foreign = (what: string): WorkspaceError =>
    new WorkspaceError('AMBIGUOUS_STATE', `the worktree cannot be recorded: ${what}`);
  // Forgets sizes and times of files, so that each is read again. Git compares times by the second,
  // and a command could set back the time of a file that it changed.
  await git.run(place, ['read-tree', 'HEAD']);
  try {
    await git.run(place, ['add', '--all', '--', '.']);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    throw foreign(error.stderr.trim().split('\n')[0] ?? '');
  }
  // Another repository inside is stored as a link, and its files would be lost.
  const { stdout } = await git.run(place, ['diff-index', '--cached', '--raw', '-z', 'HEAD']);
  const parts = splitZ(stdout);
  const link = parts.findIndex((part) => part.startsWith(':') && part.split(' ')[1] === SUBMODULE);
  if (link >= 0) throw foreign(`${parts[link + 1] ?? ''} is a repository of its own`);
  return git.text(place, ['write-tree']);
}

async function takeSnapshot(git: Git, { place, record }: OwnWorktree): Promise<Snapshot> {
  const on = await git.run(place, ['symbolic-ref', '--quiet', 'HEAD'], { allow: [1] });
  if (on.stdout.toString('utf8').trim() !== `refs/heads/${record.branch}`) {
    throw new WorkspaceError('AMBIGUOUS_STATE', `the worktree is not on ${record.branch} any more`);
  }
  const head = await requireCommit(git, place, 'HEAD');
  const { tree: headTree, parent, attemptId } = await readCommit(git, place, head);
  return { head, headTree, tree: await writeTree(git, place), parent, attemptId };
}

const KINDS: Readonly<Record<string, ChangedFile['kind']>> = { A: 'added', D: 'deleted' };

async function listChanges(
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

const isPlainPath = (path: string): boolean =>
  !path.includes('\0') && path.split('/').every((part) => !['', '.', '..'].includes(part));

/** The workspace of a job in real Git worktrees below `worktreesDir`. */
export function createGitWorkspace(options: {
  readonly env: Environment;
  /** A private directory of ReviewLoop, outside of every repository. */
  readonly worktreesDir: string;
}): Workspace {
  const git = createGit(options.env);
  const queues = new Map<string, Promise<unknown>>();

  /** Runs work on a worktree after the work before it, because all of it uses one index. */
  function use<T>(path: string, work: (worktree: OwnWorktree) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const worktree = openWorktree(path);
      await clearStaleLock(worktree);
      return work(worktree);
    };
    const result = (queues.get(path) ?? Promise.resolve()).then(run, run);
    queues.set(path, result);
    return result;
  }

  return {
    async resolvePins({ rootPath, sourceRef, baseRef }) {
      const repository = await locateRepository(git, rootPath);
      const sourceCommit = await requireCommit(git, rootPath, sourceRef);
      const baseCommit = await requireCommit(git, rootPath, baseRef);
      const mergeBase = await requireMergeBase(git, repository, sourceCommit, baseCommit);
      return { sourceCommit, baseCommit, mergeBase };
    },

    async currentRefs({ rootPath, sourceRef, baseRef }) {
      return {
        source: await findCommit(git, rootPath, sourceRef),
        base: await findCommit(git, rootPath, baseRef),
      };
    },

    async prepare({ jobId, rootPath, sourceCommit }) {
      mkdirSync(options.worktreesDir, { recursive: true, mode: 0o700 });
      const path = join(realpathSync.native(options.worktreesDir), basename(jobId));
      return prepareWorktree(git, path, { rootPath, sourceCommit });
    },

    snapshot: (path) => use(path, (worktree) => takeSnapshot(git, worktree)),

    changes: (path, from, to) =>
      use(path, async ({ place }) =>
        listChanges(git, place, from, to ?? (await writeTree(git, place))),
      ),

    diff: (path, from, to) =>
      use(path, async ({ place }) => {
        // The working files are only asked for to keep them, so nothing may be left out.
        const how = to === null ? ['--binary', '--no-renames'] : ['-M'];
        const end = to ?? (await writeTree(git, place));
        return git.text(place, [...DIFF, '-p', ...how, from, end]);
      }),

    readFiles: (path, commit, files) =>
      use(path, async ({ place }) => {
        const wanted = [...new Set(files)].filter(isPlainPath);
        const found = new Map<string, string>();
        for (let i = 0; i < wanted.length; i += MAX_PATHS) {
          const entries = await listFiles(git, place, commit, wanted.slice(i, i + MAX_PATHS));
          for (const [name, text] of await readTexts(git, place, entries)) found.set(name, text);
        }
        return new Map(files.map((file) => [file, found.get(file) ?? null]));
      }),

    checkpoint: (path, { jobId, attemptId, message }) =>
      use(path, async (worktree) => {
        const { place, record } = worktree;
        const { head: parent, tree } = await takeSnapshot(git, worktree);
        // No porcelain, so no hook, editor, template or signature can take part.
        const commit = await git.text(place, ['commit-tree', '-p', parent, tree], {
          input: `${message}\n\nReviewLoop-Job: ${jobId}\n${ATTEMPT}: ${attemptId}\n`,
          env: IDENTITY,
        });
        await git.run(place, ['update-ref', `refs/heads/${record.branch}`, commit, parent]);
        return { commit, parent, tree };
      }),

    discardChanges: (path) =>
      use(path, async ({ place }) => {
        await git.run(place, ['read-tree', '--reset', '-u', 'HEAD']);
        await git.run(place, ['clean', '-ffdq']);
      }),

    reset: (path, commit) =>
      use(path, async ({ place, record }) => {
        const branch = `refs/heads/${record.branch}`;
        // First the branch: a crash in between leaves files that differ, and those are discarded.
        await git.run(place, ['update-ref', branch, commit]);
        await git.run(place, ['symbolic-ref', 'HEAD', branch]);
        await git.run(place, ['read-tree', '--reset', '-u', 'HEAD']);
        await git.run(place, ['clean', '-ffdq']);
      }),

    locationMap: (path, from, to) =>
      use(path, async ({ place }) => createPlaceMap(git, place, from, to)),
  };
}
