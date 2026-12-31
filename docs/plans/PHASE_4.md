# Phase 4 technical plan: Git and vertical slice

Detail for tasks 4.1 to 4.5 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-4-git-and-vertical-slice). The design it implements is [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) sections 5, 12, 13 and 16, [SECURITY.md](../SECURITY.md), and ADR [0006](../decisions/0006-containment.md).

**Result:** `reviewloop start` reviews a real branch: real Git worktrees, real checks in the sandbox, real agents. In tests the agents are scripted. A run with real accounts needs the user.

Contents: [1 Scope](#1-scope) · [2 What was tested](#2-what-was-tested) · [3 Design corrections](#3-corrections-to-the-design) · [4 Packages](#4-packages) · [5 Git base](#5-git-base-41) · [6 Worktrees](#6-worktrees-42) · [7 Checks](#7-checks-43) · [8 Wiring](#8-wiring-44) · [9 Command](#9-command-line-44) · [10 Tests](#10-tests) · [11 Commits](#11-branches-commits-and-progress) · [12 Exit gate](#12-exit-gate) · [13 Risks](#13-risks)

## 1. Scope

| In | Out, and where it goes |
|---|---|
| Pinning refs, refusing repositories we cannot handle | Apply, patch export, discard, cleanup of old worktrees (Phase 6) |
| Worktree per job, snapshots, checkpoints, line mapping | Automatic rebase (not planned) |
| Setup and check commands in the sandbox, failure signatures | Approving commands that a repository proposes (5.1). Until then they are shown and not run |
| `reviewloop start` and `reviewloop resume`, engine in the same process | Answering questions and approvals (5.1), other commands and the daemon (Phase 6) |
| Conventions files in prompts, left over from Phase 2 | Automatic retry, waiting for a limit (5.4) |
| S01, S02, S03, S10 with real Git and checks. First pass of S07 and S14 | Killing the real process at every crash point (5.5) |

## 2. What was tested

On 2026-12-26, Linux x64, Git 2.43, bubblewrap. These facts shape the design.

| Question | Result |
|---|---|
| Can a `.gitattributes` file written by an agent make our `git add` start a program? | **Yes**, if the user's Git configuration has a filter driver of that name. Overriding each driver with an empty command (`-c filter.<name>.clean=` and so on) stops it |
| Does `rev-parse --verify --end-of-options` refuse `--all`? | Yes |
| A nested repository in the worktree | `git add` fails (128) if it has no commit, else stores a link to it. Both must stop the job |
| A worktree directory that disappeared | `git worktree add` refuses, unless forced. We decide ourselves instead |
| Does Git work in the sandbox with the shared Git directory read-only? | Reading works. `git add`, `git config` and writing `.git` fail |
| Can a sandboxed command see a denied directory around its own? | No. The database next to the worktree is invisible |
| Does a process that leaves its group (`setsid`) survive the command? | Not on Linux: the sandbox has its own process namespace. macOS has none, see [risks](#13-risks) |
| Can SQLite serve as a lock between processes? | Yes. `BEGIN EXCLUSIVE` on its own file refuses a second owner, also in the same process, and ends with the process, also after `SIGKILL` |

## 3. Corrections to the design

Each is applied to the design documents in the commit that implements it.

| # | Current text | Correction | Why |
|---|---|---|---|
| G1 | Every call uses `-c core.hooksPath` and two more | Also empty every configured filter driver, turn off automatic maintenance, ignore replace refs, treat paths literally | Section 2. Replace refs would show other content than the commit has |
| G2 | Checkpoint is a `git commit` | `write-tree`, `commit-tree`, `update-ref <new> <expected old>` | No hooks, editor, signing or templates by construction. A moved branch is refused |
| G3 | Git finds the repository through the worktree | Always pass `--git-dir` and `--work-tree`, from a record that ReviewLoop wrote outside the worktree | A changed `.git` file could point to a configuration that starts programs |
| G4 | A network command may reach the network | `network: true` means the public package registries. A list of host names replaces it. | The sandbox needs exact hosts, and this limits what an install script can send, and where |
| G5 | Logs: 10 MB per stream | One log in the order of output: first and last 1.5 MB. Standard output is kept apart, up to 8 MB, for parsing | Redaction handles 4 MB at once. Order matters to whoever reads it |
| G6 | A failure is known before if its signature is equal | It is also known if the failing tests are a **subset** of those that failed before, with the same exit code | Fixing one of two broken tests would look like a new failure |
| G7 | Commands proposed by a repository need approval | Not run at all in this phase. `start` prints them and the file to put them in | No approval command exists yet. Safe, and nothing is hidden |
| G8 | Lock file with a process ID | An SQLite lock | No stale locks, no race when taking one over |
| G9 | Pino for logging | A small JSON-lines writer | A few lines per second need no dependency |
| G10 | Engine works on every runnable job | `run` can be limited to one job | `start` must not silently continue an old job and spend quota on it |
| G11 | Checks get a private `HOME` | One `HOME` per job, one `TMPDIR` per command | Package managers keep what `setup` installed in `HOME` |

## 4. Packages

New: `packages/git`, `packages/validation`.

```text
packages/git/src/
  exec.ts        runs Git with fixed settings
  refs.ts        names to commits
  preflight.ts   what the repository is, and whether we can work on it
  inspect.ts     snapshot, changes, diff, file contents
  places.ts      follows lines from one version to another
  worktree.ts    create, adopt, record
  checkpoint.ts  commit, discard
  workspace.ts   the Workspace port, made of the above
packages/validation/src/
  runner.ts      the CheckRunner port
  output.ts      bounded buffers
  parsers.ts     failing tests from JUnit XML, TAP, Vitest and Jest JSON
  hosts.ts       package registries
packages/runtime/src/
  compose.ts     puts everything together
  system.ts      clock, IDs
  logging.ts     JSON lines, rotated
  start.ts       from a directory and options to a job
  report.ts      job summary for people and programs
packages/storage/src/lock.ts     instance lock
packages/core/src/rules/checks.ts   comparison with the baseline
apps/cli/src/commands/{start,resume,follow}.ts
```

No new outside dependency.

## 5. Git base (4.1)

### 5.1 Running Git

`createGit(env)` returns `git(dir, args, options)`. It uses `execFile` with an argument array.

- Environment: allowlist with `PATH`, `HOME`, `XDG_CONFIG_HOME`, `LANG`; no `GIT_*` variable passes. Set: `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, `GIT_NO_REPLACE_OBJECTS=1`, `GIT_LITERAL_PATHSPECS=1`, `LC_ALL=C`.
- The user's Git configuration is still read, because it holds `safe.directory`, `core.excludesFile` and line-ending rules.
- Settings: `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `commit.gpgsign=false`, `gc.auto=0`, `maintenance.auto=false`, `core.quotePath=false`, and four empty values per filter driver found with `git config --get-regexp`.
- Output is bytes. Names must be valid UTF-8, else the repository is refused.

### 5.2 Refs

`resolveCommit(ref)` runs `rev-parse --verify --quiet --end-of-options <ref>^{commit}`. Only hashes are used after that.

`nameRef(ref)` gives the name that is stored with the job: the full name of a branch or tag, or the hash. `HEAD` becomes the branch that is checked out, so switching branches later does not make the job stale. On a detached `HEAD` it becomes the hash.

Default base, in this order: `refs/remotes/origin/HEAD`, `main`, `master`. If none exists, the user must name one.

### 5.3 Preflight

`inspectRepository({path, source, base})` returns root, shared Git directory, both refs with commits, merge base, number of changed files, conventions, the text of `.reviewloop.yaml` **at the base commit**, and tracked files that look like secrets.

It fails with a `PreflightError`, a `WorkspaceError` with a `problem`:

| Problem | Found by |
|---|---|
| `NOT_A_REPOSITORY`, `BARE` | `rev-parse` |
| `NO_COMMITS` | `HEAD` has no commit |
| `OPERATION_IN_PROGRESS` | Merge, rebase, cherry-pick, revert or bisect files in the Git directory |
| `REF_NOT_FOUND`, `NO_DEFAULT_BASE` | Section 5.2 |
| `SHALLOW` | No merge base, and the clone is shallow |
| `UNRELATED` | No merge base |
| `SAME_COMMIT` | Nothing to review: source is contained in base |
| `SUBMODULES` | Mode `160000` in the source tree |
| `FILTERS` | A `.gitattributes` in the source tree names `lfs`, or a driver that is marked as required |
| `PARTIAL_CLONE` | `extensions.partialClone`: reading could contact a server |
| `UNREADABLE_NAME` | A file name is not UTF-8 |

A dirty workspace is no error. The user is told how many files are not part of the review.

**Tests:** each row; detached; branch in a linked worktree; names with spaces, quotes, line breaks, a leading `-` and `*`; refs such as `--all`, `-x`, `a..b`, `:/text`; `GIT_DIR` in the environment has no effect.

## 6. Worktrees (4.2)

### 6.1 Create and adopt

Path `<data>/worktrees/<job-id>`, branch `reviewloop/job-<ulid>`. Before Git is called, ReviewLoop writes `<data>/worktrees/<job-id>.json` with root, Git directories, branch and source commit. This record is the proof of ownership.

```mermaid
flowchart TD
    A[prepare] --> B{record exists?}
    B -- no --> C{path or branch exists?}
    C -- yes --> X[AMBIGUOUS_STATE]
    C -- no --> D[write record, git worktree add]
    B -- yes --> E{branch at source commit, or missing?}
    E -- no --> X
    E -- yes --> F{worktree complete and unchanged?}
    F -- yes --> G[adopt]
    F -- no --> H[remove the half-made one] --> D
```

Every later call reads the record, passes `--git-dir` and `--work-tree`, and first checks that the `.git` file is still the one that Git wrote. Anything else is `AMBIGUOUS_STATE`.

### 6.2 Content

| Port method | How |
|---|---|
| `snapshot` | `read-tree HEAD`, `add --all`, refuse links to other repositories, `write-tree`; `HEAD`, its tree, parent and trailer from `cat-file` |
| `changes` | `diff-tree -r -z --raw --numstat --no-renames` |
| `diff` | `diff-tree -p -M --no-ext-diff --no-textconv`; with `--binary` when it saves changes before discarding them |
| `readFiles` | `ls-tree -z`, then `cat-file --batch` by hash. Not text, larger than 1 MB, or no regular file: null |
| `checkpoint` | `write-tree`, `commit-tree` with fixed author and the two trailers, `update-ref` with the expected old value |
| `discardChanges` | `read-tree --reset -u HEAD`, `clean -ffdq`. Ignored files stay, such as installed packages |
| `locationMap` | `diff-tree -U0 -M`. Lines outside a hunk shift; lines inside one are gone. A range keeps its surviving lines |
| `currentRefs` | Section 5.2, null for a ref that is gone |

The index is the worktree's own, so nothing of the user's is involved. Calls for one worktree run one after another. An `index.lock` left by a killed process is removed after it is 5 seconds old, because only we use this worktree.

**Tests:** the port against real Git, for every method; hooks, filters, `fsmonitor` and external diff do not run; crash states of the diagram; user's files, index, stash, refs, configuration and hooks byte-identical after a whole life of a worktree, except the new branch and the worktree entry; changed `.git` file; nested repository.

## 7. Checks (4.3)

### 7.1 Running

1. Test the sandbox once per engine with the escape test. If it fails: `SandboxUnavailableError`.
2. Find the program in `PATH` or the worktree. Missing: `ERROR`, with the reason in the log.
3. Make a `TMPDIR` for the command. `HOME` is `<data>/homes/<job-id>`.
4. Wrap, start under the launcher of Phase 3, collect output.
5. End, timeout or abort: stop the group, wait, remove `TMPDIR`.

| Rule | Value |
|---|---|
| Environment | `PATH`, `LANG`, `LC_*`, `CI=1`, private `HOME` and `TMPDIR`, `TERM=dumb`, and names that the user listed |
| Write | Worktree without `.git`, `HOME`, `TMPDIR` |
| No reading | ReviewLoop's data and configuration; `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.azure`, `.config/gcloud`, `.config/gh`, `.codex`, `.claude`, `.claude.json`, `.netrc`, `.npmrc`, `.pypirc`, `.git-credentials`, `.cargo/credentials*`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, Keychains |
| Network | None; registries with `true`; else the listed hosts |
| Input | None |

| End | Outcome |
|---|---|
| Exit code 0 | `PASSED` |
| 126, 127, or missing program | `ERROR`: the command, or one that it calls, is not installed |
| Any other code, or a signal | `FAILED` |
| Time is up | `TIMED_OUT` |

### 7.2 Comparison

A parser reads standard output only if it recognizes the whole format. Names are cleaned of colors, durations, line numbers, addresses and the paths of the worktree and temporary directory. The signature is `tests <exit code> <sorted JSON list>`. More than 500 tests, output over 8 MB, or no recognized failing test gives no signature. The engine then uses name, outcome and exit code, and the comparison is **coarse**.

`packages/core` decides: a failure is pre-existing if it has the same signature, or per G6. `start` marks coarse comparisons in its report.

**Tests:** outcomes; time limit with a child that ignores `SIGTERM`; 200 MB of output with bounded memory; environment; reading credentials, database and user's files; writing outside, into `.git` and shared Git data; network; abort leaves no process; each format, with malformed and hostile input; subset rule as a property test.

## 8. Wiring (4.4)

`openRuntime({env, home, providers?})` takes the instance lock, opens storage and builds the engine with real parts. `providers` lets tests pass scripted agents; the CLI has no option or variable for it.

`startJob` in order:

1. `inspectRepository`. Find or add the repository.
2. Data notice, once per repository: code goes to OpenAI and Anthropic, any file in the repository may be sent, their terms apply, and the user needs the right to share it.
3. Load configuration with the repository's file from the base commit. Report what was ignored or proposed.
4. No required check: refuse, unless the user accepts reviews without checks for this repository.
5. Freeze, start, run only this job.

**Conventions:** `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md` in the root **of the base commit** go to every agent as untrusted text, 20,000 characters each. The branch under review cannot change them.

**Log:** `<logs>/reviewloop.log`, one JSON object per line, redacted, 5 files of 10 MB. It has events and errors, never prompts, answers or code.

## 9. Command line (4.4)

```text
reviewloop start [--repo <path>] [--source <ref>] [--base <ref>] [--profile <name>]
                 [--max-iterations <n>] [--supersedes <job>]
                 [--accept-data-notice] [--accept-no-checks] [--json]
reviewloop resume <job> [--json]
```

- `start` waits until the job needs the user or has ended. Progress goes to stderr, the result to stdout.
- On a terminal, the two notices can be answered with `yes`. Without one, only the flags count.
- Ctrl-C stops cleanly and prints the `resume` command. `resume` also continues a paused or rate-limited job. A blocked one needs a remedy, which comes with 5.1.
- Text from agents and Git is stripped of terminal control characters.
- The report has state, reason, findings, checks, branch, worktree, and what to do next. `--json` adds to `JobSummary` the same lists.
- Exit codes: section 16 of the design.

## 10. Tests

| File | Shows |
|---|---|
| `packages/git/test/*.test.ts` | Sections 5 and 6, on real repositories |
| `packages/git/test/metadata-integrity.test.ts`, `ref-injection.test.ts` | S5 and S10 of the threat model |
| `packages/validation/test/*.test.ts`, `limits.test.ts` | Section 7, S14 of the threat model |
| `packages/runtime/test/*.test.ts` | Lock, log, IDs, start |
| `tests/e2e/slice.test.ts` | S01, S02 and S03 through the CLI function: real Git, real checks, scripted agents |
| `tests/e2e/s07-validation-regression.test.ts` | Known failure, new failure, fixed one |
| `tests/e2e/s10-workspace-untouched.test.ts` | A dirty checkout with stash, index, hooks and untracked files is byte-identical after a job |
| `tests/e2e/s14-security.test.ts` | A hostile repository: hooks, attributes, configuration, checks that try to get out |

Tests that need the sandbox are skipped where it is missing, but fail in CI.

## 11. Branches, commits and progress

- This plan is committed and pushed on `claude/blissful-maxwell-7qnghm`, before any Phase 4 code.
- **Phase 3 is not in `main`.** Pull request 4 was merged into the Phase 2 branch after that branch had been squashed into `main`. This branch therefore first merges it. Its content is exactly that of pull request 4.
- Building happens on **`claude/phase-4-git-and-vertical-slice`**. Its pull request targets `main` and brings Phase 3 along.
- Every commit passes the format check, lint, build, boundaries and tests. Each is pushed when made, and records the previous commit's hash and result in `docs/PROGRESS.md`.

| # | Task | Commit |
|---|---|---|
| 0 | Plan | `docs: add the Phase 4 technical plan` |
| 1 | 4.1 | `feat(git): run Git with fixed settings` |
| 2 | 4.1 | `feat(git): resolve and pin review inputs` |
| 3, 4 | 4.2 | `feat(git): implement isolated worktree management`, with the line mapping, because the port needs both |
| 5 | 4.3 | `feat(core): compare failing tests with the baseline` |
| 6 | 4.3 | `feat(validation): recognize failing tests` |
| 7 | 4.3 | `feat(validation): run contained checks` |
| 8 | 4.4 | `feat(core): give agents the conventions of the repository` |
| 9 | 4.4 | `feat(runtime): lock, log, clock and IDs` |
| 10 | 4.4 | `feat(orchestrator): run the review and remediation loop` |
| 11 | 4.4 | `feat(cli): start and resume a review` |
| 12 | 4.5 | `test(e2e): verify the vertical slice` |
| 13 | 4.5 | `test(e2e): verify regressions, isolation and hostile repositories` |
| 14 | Gate | `docs: record Phase 4 results` |

## 12. Exit gate

1. From a fresh clone on Linux, `pnpm install --frozen-lockfile && pnpm check` passes without network, login or provider program.
2. `reviewloop start` finishes on a fixture with a seeded defect, and the user's checkout is proven unchanged.
3. CI passes on Linux and macOS. What did not run on macOS is named in PROGRESS.
4. Break the code on purpose: let hooks run, leave filters on, trust the `.git` file, skip the old value in `update-ref`, adopt a foreign directory, give checks the whole environment, let them read the data directory, count a new failure as known, run a proposed command, read `.reviewloop.yaml` from the source branch. A test must catch each one.
5. PROGRESS says that no real account was used, unless the user ran it.

Work then stops for the go-ahead on Phase 5.

## 13. Risks

| Risk | Response |
|---|---|
| On macOS a check can leave a process behind that made its own session | The sandbox still holds it. Recorded as a residual risk |
| On macOS checks cannot open local ports in the sandbox | They fail at baseline too, so nothing is blamed on the branch. Decide on a setting when a real project needs it |
| A new `.gitignore` rule hides a file that the checks use | Reviewers see the rule in the diff. Ignored files are never part of the result |
| Commands that need private registries | List the host. A login for it must be passed by name |
| Most test tools print no format that we recognize | Coarse comparison, and the report says so |
| Large repositories make snapshots slow, because every file is read each time | On purpose: Git compares file times only by the second, so a command could hide a change. Measure with real use |
| Scripted agents are better than real ones | Only the user can start a real run |
