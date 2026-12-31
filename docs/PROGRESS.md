# Progress

**Current phase:** 10, hardening and release. Built, in review. Phases 5 to 9 are in review as pull requests [6](https://github.com/Jam3sl1u/Looper/pull/6), [7](https://github.com/Jam3sl1u/Looper/pull/7), [8](https://github.com/Jam3sl1u/Looper/pull/8), [9](https://github.com/Jam3sl1u/Looper/pull/9) and [10](https://github.com/Jam3sl1u/Looper/pull/10).

The user gave the go-ahead for all remaining phases on 2026-12-31. Each is a branch and a pull request on top of the one before, so they are merged in order.

**Integration with real accounts is unproven.** The real Codex and Claude programs have run, but only against a local server with a dummy key. No model has been called. Only the user can change that, with [the manual smoke test](research/PROVIDER_CAPABILITIES.md#7-manual-smoke-test-macos).

`reviewloop start` reviews a real branch with real Git and real checks. Only the models were scripted in every run so far.

## Completed

| Date | Milestone | Commit |
|---|---|---|
| 2026-12-23 | Phase 0: research, design, threat model, plan | `6d6be2c` ([pull request 1](https://github.com/Jam3sl1u/Looper/pull/1)) |
| 2026-12-23 | Phase 1 technical plan | `d72c871` |
| 2026-12-23 | 1.1 Workspace, strict TypeScript, lint, import boundaries (9 tests) | `9d8240b` |
| 2026-12-23 | 1.2 CI on Linux (Node 22, 24) and macOS (Node 22) | `ccf2bfb` |
| 2026-12-23 | 1.3 Contracts: enums, identifiers, errors | `baf771f` |
| 2026-12-23 | 1.3 Contracts: review, plan and implementation reports with JSON Schema snapshots | `729b629` |
| 2026-12-23 | 1.3 Contracts: events, job summary, provider data, API requests | `6d9a734` |
| 2026-12-23 | 1.6 Test support: temporary directories and repositories, clock, IDs | `6ea2e43` |
| 2026-12-23 | 1.4 Config: schemas per source, defaults, three profiles, value-free errors | `b0d69ce` |
| 2026-12-23 | 1.4 Config: precedence, profiles, directories, frozen and hashed result | `b067a73` |
| 2026-12-23 | 1.4 Config: `.reviewloop.yaml` tightens or proposes, checked by a property test | `e2e1d6f` |
| 2026-12-23 | 1.5 Storage: schema `0001`, migrations with backup and checksums, private files | `09c32fa` |
| 2026-12-23 | 1.5 Storage: artifact store, verified on read, safe against crashes | `503ae95` |
| 2026-12-23 | 1.5 Storage: jobs, events, outbox, leases, attempts, iterations, configurations, repositories | `270a30d` |
| 2026-12-23 | 1.5 Storage: test for the write lock, found missing by breaking the code on purpose | `c392a37` |
| 2026-12-23 | Phase 2 technical plan | `6e3f255` |
| 2026-12-23 | 2.3 Core ports: records and repository interfaces moved from storage | `08eb23f` |
| 2026-12-23 | 2.1 State machine: transitions T01 to T33, preconditions, remedies | `cfdb3f3` |
| 2026-12-23 | 2.5 Findings: fingerprints, matching, lifecycle, effects of each report | `a72e676` |
| 2026-12-23 | 2.2 Rules: agent reports checked for contradictions | `990d76f` |
| 2026-12-24 | 2.2 Readiness gate G1 to G8, risk triggers, stop rules | `01f10b9` |
| 2026-12-24 | 2.3 Ports for providers, workspace, checks and prompts; scripted fake provider | `6b0f886` |
| 2026-12-24 | 2.4 Prompts: lookup, variables, separated untrusted text | `7fa7365` |
| 2026-12-24 | 2.4 Built-in prompts, frozen and hashed with the job | `1d2a65d` |
| 2026-12-24 | 2.6 Storage for findings, reports, questions, checkpoints, checks | `38768e4` |
| 2026-12-24 | 2.6 Atomic transitions, leases, scheduler | `71e3307` |
| 2026-12-24 | 2.6 Agent stages: health, prompt, validation, repair | `9156418` |
| 2026-12-24 | 2.6 Review and remediation loop on simulated Git and agents | `f01a2e0` |
| 2026-12-24 | 2.6 Questions, answers, pause, resume, cancel, accept | `7b71553` |
| 2026-12-24 | 2.6 Recovery of interrupted jobs (C1–C8 on simulated Git) | `a7052af` |
| 2026-12-24 | 2.7 Mocked loop, end to end (S01–S05, S13, failures) | `97bd315` |
| 2026-12-24 | 2.7 Crash and restart at every step of two scenarios | `a9abb88` |
| 2026-12-24 | 2.6 Tests for two commit guards, found missing by breaking the code on purpose | `05dd6e1` |
| 2026-12-24 | Phase 3 technical plan | `9d88c3a` |
| 2026-12-24 | 3.1 Child environments from an allowlist, redaction | `242adad` |
| 2026-12-24 | 3.1 Paths confined to a root | `4776fed` |
| 2026-12-24 | 3.1 Supervised provider processes | `7a9af67` |
| 2026-12-24 | 3.2 Sandbox with Seatbelt and bubblewrap, and an escape test | `23b6866` |
| 2026-12-24 | 3.3 Overage only with approval, no model change within a job | `6efd336` |
| 2026-12-24 | 3.3 Redacted transcript of every agent run | `352e673` |
| 2026-12-24 | 3.4 Codex health check, settings and environment | `508ca18` |
| 2026-12-24 | 3.4 Codex adapter | `3dfc13a` |
| 2026-12-24 | 3.5 Claude tool policy | `e211f2e` |
| 2026-12-24 | 3.5 Claude adapter | `4df8857` |
| 2026-12-24 | 3.4, 3.5 Contract tests with the real programs | `4394d18` |
| 2026-12-24 | 3.6 Doctor | `5d90be7` |
| 2026-12-24 | 3.7 S08 through the whole engine, and S02 with both real adapters | `905f564` |
| 2026-12-24 | 3.7 Live smoke test, opt-in, not run yet | `f906c35` |
| 2026-12-24 | Fixes found by the first CI runs with the real Claude program (Linux green) | `fa9f0be` |
| 2026-12-24 | First macOS run: temporary files of Claude fixed, all green | `9d96338` |
| 2026-12-26 | Phase 3 merged into the Phase 4 branch, content identical to pull request 4 | `f976fa8` |
| 2026-12-26 | Phase 4 technical plan | `9dbbdcc` |
| 2026-12-26 | 4.1 Git with fixed settings: no hooks, filters or replace refs (7 tests) | `2dd8de1` |
| 2026-12-26 | 4.1 Refs, preflight with 12 named problems (31 tests) | `2b0ca8e` |
| 2026-12-26 | 4.2 Worktrees, snapshots, checkpoints, line mapping; nothing of the user changes (30 tests) | `1e3b82a` |
| 2026-12-26 | 4.3 Failing tests from JUnit XML, TAP, Vitest and Jest; compared with the baseline | `f0b7c8e` |
| 2026-12-26 | 4.3 Setup and check commands in the sandbox, with limits (25 tests) | `e1774be` |
| 2026-12-26 | 4.4 Agents get the conventions of the base branch; the engine can work on one job only | `5720519` |
| 2026-12-26 | 4.4 Instance lock, real clock and IDs, log file (8 tests) | `0aa76c2` |
| 2026-12-26 | 4.4 The engine with its real parts; what a job needs before it starts (7 tests) | `a8a5f94` |
| 2026-12-26 | 4.4 `reviewloop start` and `resume` (24 tests) | `625b6df` |
| 2026-12-26 | 4.5 S01, S02, S03 and stop and resume through the command line, with real Git and real checks (5 tests) | `b1bc7d4` |
| 2026-12-26 | 4.5 S07, S10 and S14: known and new failures, a dirty checkout that stays byte-identical, a hostile repository (7 tests) | `4355ca9` |
| 2026-12-26 | 4.5 Tests for two second layers in Git, found missing by breaking the code on purpose | `8511644` |
| 2026-12-31 | Phase 5 technical plan | see the pull request |
| 2026-12-31 | 5.1 Approvals, commands a repository proposes, remedies, audit log, `jobs` commands | see the pull request |
| 2026-12-31 | 5.2 Desktop notifications | see the pull request |
| 2026-12-31 | 5.3 Oscillation, broad edits and the time limit | see the pull request |
| 2026-12-31 | 5.4 Retries, and going on when a limit is over | see the pull request |
| 2026-12-31 | 5.5 Recovery from a killed process at C1 to C9 | see the pull request |
| 2026-12-31 | 5.6 Stale results | see the pull request |
| 2026-12-31 | Phase 6 technical plan | see the pull request |
| 2026-12-31 | 6.1 to 6.4 Daemon, authentication, routes, events, client package | see the pull request |
| 2026-12-31 | 6.5 Apply, patch, discard, cleanup | see the pull request |
| 2026-12-31 | 6.6 Every command through the daemon | see the pull request |
| 2026-12-31 | 6.7 launchd and systemd service | see the pull request |
| 2026-12-31 | Phase 7 technical plan | see the pull request |
| 2026-12-31 | 7.1 to 7.3 Extension: commands, tree, questions, diffs, status bar, package | see the pull request |
| 2026-12-31 | Phase 8 technical plan | see the pull request |
| 2026-12-31 | 8.1 to 8.3 Plugin: client, tool window, dialogs, package. S15 | see the pull request |
| 2026-12-31 | Phase 9 technical plan | see the pull request |
| 2026-12-31 | 9.1 to 9.3 Dashboard: sign-in, shared parts, pages | see the pull request |
| 2026-12-31 | 10.1, 10.2, 10.4 Security review, load tests, guides | see the pull request |

Phase 1 was squash-merged as `9890615`. The hashes from 1.1 on are commits of [pull request 2](https://github.com/Jam3sl1u/Looper/pull/2).

## Phase 1 results

| Check | Result |
|---|---|
| Fresh clone, `pnpm install --frozen-lockfile && pnpm check`, Linux, Node 22.24 | Passed at `270a30d`: 236 tests, 1 skipped. One test was added after that |
| CI, Linux, Node 22 and 24 | Passed at `270a30d` |
| CI, macOS, Node 22 | Passed at `b067a73`, before storage existed. For the finished phase see the checks on pull request 2 |
| Built packages loaded by plain Node 22 and 24 | Passed, by hand |
| Repository trust rules | 300 generated files per run. Four deliberate bugs in the rules were each caught |

All tests are unit tests or integration tests against real SQLite, real files and real Git. The skipped test (an unreadable config file) cannot run as root; it runs in CI.

Changes to the Phase 0 design are listed in [the plan, section 3](plans/PHASE_1.md#3-corrections-to-the-phase-0-design). One more was found while building: the newest event of each job must survive retention, because `job_seq` continues from it.

## Phase 2 results

| Check | Result |
|---|---|
| Fresh clone, `pnpm install --frozen-lockfile && pnpm check`, Linux, Node 22.24 | Passed at `a9abb88`: 627 tests, 1 skipped. Three tests were added after that |
| CI on Linux and macOS | See the checks on the pull request |
| Failure scenarios | None of the 18 reaches `READY_TO_MERGE` |
| Crash sweep | Two scenarios, crashed before and after every write transaction and every call to Git, a check or a provider, then restarted. Every run ends the same, without a duplicate |
| Broken on purpose | Eight bugs, in the gate, the commit, the order of report and checkpoint, matching and read-only enforcement. Six were caught. The other two (attempt and lease check in the commit) were hidden by other guards and now have their own tests |

What is real: SQLite, configuration, prompts, files in the worktree. What is simulated: agents (scripts that read the files and the prompt), Git (commits and refs in memory), checks and their sandbox, and the end of the process (an engine that stops at a given point, not a killed process).

Not in this phase, as planned: granting approvals, automatic retry and waiting for a limit to reset, `BROAD_EDIT`, oscillation and time limits, remedies other than `RETRY` and `RAISE_LIMIT`.

Changes to the design are listed in [the plan, section 2](plans/PHASE_2.md#2-corrections-to-the-design). Found while building:

- A final review that required changes may be repeated on the same content, for example after its findings were rejected. Only a passed one is unique.
- Refs of the user's repository are not compared after each agent run, because the user may commit meanwhile. The final gate compares the two pinned ones.
- A change outside the plan is committed to the job's own branch before the user is asked, so that waiting cannot lose it.

## Phase 3 results

| Check | Result |
|---|---|
| Fresh clone, `pnpm install --frozen-lockfile && pnpm check`, Linux | Passed at `f6c2383`: 956 tests, 1 skipped |
| CI, Linux, Node 22 and 24, with contract and sandbox tests | Passed at `9d96338` |
| CI, macOS, Node 22, with contract and sandbox tests | Passed at `9d96338` |
| Contract tests: real Codex | 6 of 6, here and in CI |
| Contract tests: real Claude, inside the sandbox | 8 of 8, only in CI. It was not started in the development container, which has a login of its own |
| S08 | 45 failures of either provider, before and during a run. Each stops the job with its reason. None leads to another model, provider or way to pay, or to `READY_TO_MERGE` |
| Broken on purpose | 12 bugs, among them `sandboxMode` set, an unknown tool allowed, start without release, overage ignored, whole environment passed. Each was caught |
| Live, `pnpm test:live` | **Not run.** Its code was tried with stand-in programs |

Changes to the design are listed in [the plan, section 3](plans/PHASE_3.md#3-corrections-to-the-design). Found while building:

- The sandbox needs `ripgrep` on Linux, and on Ubuntu 24.04 and later also a changed AppArmor setting. See [SECURITY.md](SECURITY.md#containment-by-platform).
- Claude Code always reports some plugins that are part of the program (path `builtin`). Those are accepted, all others stop the run.
- On macOS, Claude Code puts temporary files in `/tmp` whatever `TMPDIR` says. The sandbox blocked that, so `CLAUDE_CODE_TMPDIR` is set too.
- Claude needs schemas without `$schema`, and tool search turned off, or it offers a tool that we did not ask for.
- The engine checks both logins before the first run, so a wrong one costs no quota.

Open items of the research, now:

| # | State |
|---|---|
| R4, R5, R6 | Closed. Covered by contract tests |
| R1, R2, R7, R9 | Open. R1, R2 and R7 are answered by the live test |
| R3, R8 | Open for the Keychain, which only the user's Mac can show |

## Phase 4 results

| Check | Result |
|---|---|
| Fresh clone, `pnpm install --frozen-lockfile && pnpm check`, Linux, Node 22 | Passed at `8511644`: 1134 tests, 1 skipped |
| CI | Linux, Node 22 and 24: passed at `4355ca9`. macOS: first run stopped tests at 5 seconds, so the limit was raised; see the checks on the pull request |
| `reviewloop start` on a repository with a seeded defect | Ready after one fix, on its own branch. Real Git, real checks in the sandbox, scripted agents |
| The user's checkout | Byte-identical after a job, with a stash, a different index, changed, untracked and ignored files, and a hook. New are only our branch, objects and the worktree entry |
| Hostile repository | Filters, a script that tries 11 ways out of the sandbox, commands proposed by the repository, instructions in `AGENTS.md`: none had an effect |
| Built program as its own process | Tried by hand up to the login check, with providers turned off |
| Broken on purpose | 13 bugs. 11 were caught at once. The other two (an update of the branch without its old value, use of the `.git` file) were hidden by an earlier check and now have their own tests |
| Real accounts | **Not run** |

Changes to the design are listed in [the plan, section 3](plans/PHASE_4.md#3-corrections-to-the-design). Found while building:

- Git notices a changed file by its times, which it compares only by the second. Every snapshot therefore reads all files again.
- Filter names can contain `=`, which `git -c` cannot express. Filters are turned off through the environment instead.
- A check that failed before the review still needs the user's word before the job is ready, as the build plan demands. Until approvals exist (5.1), such a job ends in `AWAITING_APPROVAL` with its result on the branch.
- After a crash or `SIGKILL`, `resume` can wait up to a minute for the lease of the ended engine.

Not in this phase, as planned: answers, approvals and remedies on the command line, running commands that a repository proposes, applying a result, cleanup of worktrees.

## Phase 5 results

| Check | Result |
|---|---|
| S04 to S09, S11 to S13 | Passed, except applying in S11, which is part of Phase 6 |
| S09 | A real process is ended with `SIGKILL` at C1, C2, C3, C4, C5, C7 and C9, on real Git and SQLite. Another process then finishes the job, with one commit and one notification. C6 needs a commit of someone else and is tested in the engine |
| Notifications | The commands for macOS and Linux are tested, **but none was shown on a real desktop yet** |

Changes to the design are listed in [the plan](plans/PHASE_5.md#changes-to-the-design). Found while building:

- After a crash, `resume` no longer waits up to a minute: whoever holds the instance lock knows that the other engine is gone.
- A user who merges the result by hand moves the source branch. That looked stale, and now completes the job.
- `reviewloop resume` is now `reviewloop jobs resume`, as in the build plan.

## Phase 6 results

| Check | Result |
|---|---|
| All earlier end-to-end tests | Passed through the daemon and its API |
| S11, S16 | Passed with real Git: apply, a moved branch, uncommitted changes, conflicts, another target |
| C10 | An apply that is interrupted before or after the branch moved is sorted out at the next start |
| S14 for the API | A wrong token, host or origin is refused, also with the right token for the last two |
| Closing the terminal | Tried by hand on Linux with the built program: the daemon went on in a session of its own |
| Service | The systemd unit passes `systemd-analyze verify`. **Neither service was installed on a real machine yet** |

Changes to the design are listed in [the plan](plans/PHASE_6.md#changes-to-the-design).

## Phase 7 results

| Check | Result |
|---|---|
| With a stand-in for the VS Code API and a real daemon | Start, notices, question, finding, code, diff, apply, hostile text, a daemon that goes and comes back |
| In real VS Code 1.151.1 on Linux | The `.vsix` was installed. It connected, listed the job, and opened a finding, the code and the diff |
| Cursor, macOS, remote workspaces | **Not tested** |

## Phase 8 results

| Check | Result |
|---|---|
| S15 | The command line, the extension and the plugin show the same question, result and end of a job |
| In real PyCharm 2025.2.6.1 on Linux, daemon with scripted agents | The plugin was installed. Start, live updates, notification, finding, code, diff and hostile text work. Applying was opened, not confirmed |
| Plugin verifier | Compatible with PyCharm 2025.2.6.1 and 2026.3.2, no internal or deprecated API |
| Answering a question in the IDE | **Not tried by hand**, only the client and the texts are tested |
| Other JetBrains IDEs, macOS | **Not tested** |

## Phase 9 results

| Check | Result |
|---|---|
| Sign-in | A code works once and for a minute. The cookie alone, the second secret alone, another origin and the token from a page are refused |
| In Chromium with a real daemon and scripted agents | Live updates, a cut connection, question, applying, errors, hostile text, keyboard |
| Accessibility | axe finds nothing in the light and the dark theme |
| Firefox, Safari, a screen reader | **Not tested** |

## Phase 10 results

| Check | Result |
|---|---|
| Threat model | All 14 rows have tests. Most file names in the table were from the design and did not exist; a test now keeps them correct |
| 1,000 jobs in the history | A list of 100 and the start of the daemon take less than 5 seconds together, and a new job runs as before |
| A change of 2,000 files and 10 MB | Reviewed, shown and applied |
| 20 rounds, and 8 jobs at once in one repository | All end ready |
| Install by the README, fresh clone, empty home directory, Linux | Works. The command `reviewloop` was missing from the guide |
| Real accounts, a Mac, ReviewLoop on itself | **Open.** [LIVE_CHECK.md](LIVE_CHECK.md) |

## User decisions

| Date | Decision |
|---|---|
| 2026-12-23 | Claude through the existing subscription login, personal use only |
| 2026-12-23 | macOS is the primary platform |
| 2026-12-23 | Stop at the end of each phase |
| 2026-12-23 | Work on a branch and open a pull request when done |
| 2026-12-23 | Commit a detailed plan for each phase first, then build it on a separate branch |
| 2026-12-24 | Phase 2 was not finished or merged as believed: finish it first, then build Phase 3 in a pull request on top of it |
| 2026-12-26 | Go-ahead for Phase 4: plan first, then build on another branch and open a pull request |
| 2026-12-31 | Build every remaining phase, each on its own branch with a pull request that contains the plan. Keep it simple. Ask when input is needed |
| 2026-12-31 | The user is the only author of commits and pull requests |

## Open

- On macOS, Apple's `/usr/bin/git` cannot store its cache in Codex's sandbox, so one call can take several seconds (seen in CI, with Xcode). Reviews still work, but slower. Calling the real `git` directly could help
- R1, R2, R3, R7, R8 and R9 in [PROVIDER_CAPABILITIES.md](research/PROVIDER_CAPABILITIES.md#6-open-items), see above
- `developers.openai.com` is blocked in the development environment, so OpenAI's pages were not read directly
- No macOS machine in the development environment. macOS is tested only through CI
- ReviewLoop is installed from a checkout. A package for npm would need its own paths for the built-in configuration and the dashboard

## Next

1. The user reviews and merges the pull requests, in order.
2. The user goes through [LIVE_CHECK.md](LIVE_CHECK.md).
