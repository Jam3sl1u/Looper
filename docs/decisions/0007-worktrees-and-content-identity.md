# 0007: Worktrees and content identity

**Status:** accepted, 2026-12-23

## Decision

- One worktree per job, in the data directory, on branch `reviewloop/job-<id>`, created from the pinned source commit.
- Only the engine runs Git. Our Git calls disable hooks, signing, fsmonitor, external diff and credential prompts.
- **Content identity is the Git tree hash.** Every review, check and gate result stores the tree hash and the effective config hash.
- Commit the checkpoint first, then check that commit. Checkpoints carry `ReviewLoop-Job` and `ReviewLoop-Attempt` trailers.
- Apply is explicit, checks the expected target commit, and defaults to a fast-forward or cherry-pick in a temporary worktree.

## Reasons

- A tree hash covers content alone, so two commits with the same content share results.
- Trailers let recovery find a commit made just before a crash.

## Alternatives

- **A separate clone:** better isolation of refs and config, but slower on large repositories, and the spec asks for worktrees. The sandbox denies writes to the shared Git directory instead.
- **`git stash create` snapshots of uncommitted work:** deferred. Only committed content is reviewed, and the CLI says so.

## Consequences

Worktrees share refs and config with the user's repository, so they are not a security boundary. Submodules and Git LFS are detected and rejected with a clear error in the first release.
