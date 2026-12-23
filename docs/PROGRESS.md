# Progress

**Current phase:** 1, foundations, in progress on `claude/phase-1-foundations`.

No provider integration has been run.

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

## User decisions

| Date | Decision |
|---|---|
| 2026-12-23 | Claude through the existing subscription login, personal use only |
| 2026-12-23 | macOS is the primary platform |
| 2026-12-23 | Stop at the end of each phase |
| 2026-12-23 | Work on a branch and open a pull request when done |
| 2026-12-23 | Commit a detailed plan for each phase first, then build it on a separate branch |

## Open

- R1 to R9 in [PROVIDER_CAPABILITIES.md](research/PROVIDER_CAPABILITIES.md#6-open-items), all needed by Phase 3
- `developers.openai.com` is blocked in the development environment, so OpenAI's pages were not read directly
- No macOS machine in the development environment

## Next

Commit 1 in [plans/PHASE_1.md](plans/PHASE_1.md#10-branches-commits-and-progress).
