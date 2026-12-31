import type { MapPlace } from './places.js';

export type WorkspaceErrorCode =
  /** The repository or a ref cannot be used. Trying again does not help. */
  | 'INVALID_REPOSITORY'
  | 'INVALID_REF'
  /** Something is there that ReviewLoop did not create. */
  | 'AMBIGUOUS_STATE'
  /** Why a result was not applied. Nothing was changed. */
  | 'TARGET_MOVED'
  | 'WORKSPACE_DIRTY'
  | 'CONFLICT';

export class WorkspaceError extends Error {
  override readonly name = 'WorkspaceError';

  constructor(
    readonly code: WorkspaceErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface Pins {
  readonly sourceCommit: string;
  readonly baseCommit: string;
  readonly mergeBase: string;
}
export interface RefNames {
  readonly rootPath: string;
  readonly sourceRef: string;
  readonly baseRef: string;
}

/** The exact content of a worktree. */
export interface Snapshot {
  readonly head: string;
  readonly headTree: string;
  /** Tree of the working files, new ones included and ignored ones left out. */
  readonly tree: string;
  /** Parent of HEAD, and the attempt named in its trailer, if it is a checkpoint. */
  readonly parent: string | null;
  readonly attemptId: string | null;
}

export interface ChangedFile {
  readonly path: string;
  readonly kind: 'added' | 'modified' | 'deleted';
  /** Added plus removed lines. Null for a binary file. */
  readonly lines: number | null;
}

export interface Checkpoint {
  readonly commit: string;
  readonly parent: string;
  readonly tree: string;
}

/**
 * The isolated copy of the repository that a job works in. Nothing here touches the user's own
 * working files or branches. A `path` always comes from `prepare`.
 */
export interface Workspace {
  resolvePins(refs: RefNames): Promise<Pins>;
  /** What the refs point to now. Null when a ref is gone. */
  currentRefs(refs: RefNames): Promise<{ source: string | null; base: string | null }>;
  /** Creates the worktree of a job at a commit, or returns the one that already exists. */
  prepare(job: {
    jobId: string;
    rootPath: string;
    sourceCommit: string;
  }): Promise<{ path: string; branch: string }>;
  snapshot(path: string): Promise<Snapshot>;
  /** What changed from a commit or tree to another, or to the working files when `to` is null. */
  changes(path: string, from: string, to: string | null): Promise<ChangedFile[]>;
  diff(path: string, from: string, to: string | null): Promise<string>;
  /** Text of files in a commit or tree. Null for one that does not exist or is not text. */
  readFiles(
    path: string,
    commit: string,
    files: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>>;
  /** Commits the working files on top of HEAD, with the attempt in a trailer. */
  checkpoint(
    path: string,
    change: { jobId: string; attemptId: string; message: string },
  ): Promise<Checkpoint>;
  /** Makes the working files equal to HEAD again, removing new files that are not ignored. */
  discardChanges(path: string): Promise<void>;
  /** Puts branch and files at a commit of this job. Everything that came after it is gone. */
  reset(path: string, commit: string): Promise<void>;
  /** Removes the worktree, and the branch if it is at `commit`. Harmless if they are gone. */
  remove(path: string, branchAt: string | null): Promise<void>;
  /** Whether another branch or tag has this commit, so that nothing is lost without ours. */
  isKeptElsewhere(rootPath: string, branch: string, commit: string): Promise<boolean>;
  /**
   * The commit that a target branch would get. Changes no file and no branch. Fails with CONFLICT
   * if the result does not fit.
   */
  prepareApply(request: {
    rootPath: string;
    mode: 'fast-forward' | 'cherry-pick';
    target: string;
    sourceCommit: string;
    resultCommit: string;
    message: string;
  }): Promise<string>;
  /** Moves a branch of the user, and their files if they have it checked out. All or nothing. */
  moveBranch(request: { rootPath: string; ref: string; from: string; to: string }): Promise<void>;
  /** Follows lines from one commit or tree to another. */
  locationMap(path: string, from: string, to: string): Promise<MapPlace>;
}
