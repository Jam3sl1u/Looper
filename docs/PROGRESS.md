# Progress

**Current phase:** 3, provider integration. [Planned](plans/PHASE_3.md), being built on top of Phase 2, which waits for review in [pull request 3](https://github.com/Jam3sl1u/Looper/pull/3).

The whole loop runs, but only in tests: agents, Git and checks are **simulated**. Nothing can review a real branch yet, and no provider has been called.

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

## User decisions

| Date | Decision |
|---|---|
| 2026-12-23 | Claude through the existing subscription login, personal use only |
| 2026-12-23 | macOS is the primary platform |
| 2026-12-23 | Stop at the end of each phase |
| 2026-12-23 | Work on a branch and open a pull request when done |
| 2026-12-23 | Commit a detailed plan for each phase first, then build it on a separate branch |
| 2026-12-24 | Phase 2 was not finished or merged as believed: finish it first, then build Phase 3 in a pull request on top of it |

## Open

- R1 to R9 in [PROVIDER_CAPABILITIES.md](research/PROVIDER_CAPABILITIES.md#6-open-items), all needed by Phase 3
- `developers.openai.com` is blocked in the development environment, so OpenAI's pages were not read directly
- No macOS machine in the development environment. macOS is tested only through CI
- Files left in `artifacts/tmp` by a crash are not removed yet (Phase 6, with cleanup)
- Built-in configuration is read from the checkout; a packed install needs its own path (Phase 10)

## Next

The commits listed in [the Phase 3 plan, section 12](plans/PHASE_3.md#12-branches-commits-and-progress).
