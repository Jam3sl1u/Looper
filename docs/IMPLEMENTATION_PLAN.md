# Implementation plan

Build order for the design in [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md). Work stops at the end of each phase for the user's go-ahead.

Size is relative (S, M, L), not a time estimate. Nothing has been built yet that would support one.

## Rules for every phase

- One commit per task below, or smaller. `pnpm check` (format, lint, typecheck, import boundaries, tests, build) passes on each.
- Tests come with the code they cover. Default tests use no network, no credentials and no real provider binary.
- Update [PROGRESS.md](PROGRESS.md) at each milestone.
- Test suites:
  - Default (`pnpm test`): each package, `tests/engine`, `tests/integration`, `tests/e2e`. Sets `REVIEWLOOP_NO_PROVIDERS=1`, so that no real provider program can be found.
  - Contract (`pnpm test:contract`): the real provider programs against a local server, with a dummy key. The Claude part runs only where `CI` is set.
  - Live (`pnpm test:live`): real accounts. Only with `REVIEWLOOP_LIVE=1`, and only after a question.

## Phase 1: Foundations

Goal: a clean build with contracts, config and storage. Depends on: Phase 0 approval.

Detailed plan: [plans/PHASE_1.md](plans/PHASE_1.md). It splits these tasks into smaller commits and does 1.6 before 1.4.

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 1.1 Workspace | `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`, `.dependency-cruiser.cjs`, `vitest.config.ts`, `.nvmrc` | A deliberate bad import fails the boundary check | S | `chore: initialize monorepo and development tooling` |
| 1.2 CI | `.github/workflows/check.yml`, Linux and macOS, no secrets | Workflow runs | S | `ci: run checks on Linux and macOS` |
| 1.3 Contracts | `packages/contracts/src/{enums,review,plan,implementation,questions,events,api,errors}.ts` | Valid and malformed samples; JSON Schema snapshots | M | `feat(contracts): define versioned workflow contracts` |
| 1.4 Config | `packages/config/src/{schema,load,merge,trust,profiles}.ts`, `config/defaults.yaml`, `config/profiles/*.yaml` | Precedence; repository file can only tighten | M | `feat(config): load and merge trusted configuration` |
| 1.5 Storage | `packages/storage/src/{db,migrate,tx,artifacts}.ts`, `migrations/0001_init.sql`, `repositories/*.ts` | Fresh and repeated migration, changed checksum, newer schema, constraints, rollback, artifact hashes | M | `feat(storage): add SQLite persistence and migrations` |
| 1.6 Fixtures | `tests/support/{tmp-repo,clock,ids}.ts` | Used by later phases | S | `test: add fixture repositories and deterministic helpers` |

**Exit gate:** `pnpm install --frozen-lockfile && pnpm check` passes from a clean clone on Linux. macOS result comes from CI.

## Phase 2: Deterministic engine

Goal: the full loop with fake providers, fake Git and fake checks.

Detailed plan: [plans/PHASE_2.md](plans/PHASE_2.md). It splits these tasks into smaller commits and does 2.5 before 2.2.

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 2.1 Transitions | `packages/core/src/machine/{transition,states,effects}.ts` | One test for each of T01 to T33; every unlisted state and event pair is rejected; property test: no path to `READY_TO_MERGE` skips the gate | M | `feat(core): define the job state machine` |
| 2.2 Gate and semantic rules | `core/src/{gate,verdict}.ts` | Each G rule alone and combined; contradictory verdicts | M | `feat(core): evaluate readiness from exact content` |
| 2.3 Ports and fake provider | `core/src/ports/*.ts`, `packages/provider-fake/src/*` | Scripted success, malformed output, errors, delay, cancel | S | `feat(core): add provider port and fake adapter` |
| 2.4 Prompts | `packages/config/src/prompts/*`, `prompts/*.md` | Missing and unknown variables; no re-expansion; user text unchanged | M | `feat(config): render versioned prompts` |
| 2.5 Findings | `core/src/findings/{fingerprint,match,lifecycle}.ts` | Moved code, renames, near duplicates kept separate, illegal status changes | M | `feat(core): track finding identity and lifecycle` |
| 2.6 Engine | `core/src/engine/{engine,scheduler,attempts,effects-runner}.ts` | Atomic state and events, leases, idempotency, repair retries | L | `feat(core): execute jobs with durable attempts` |
| 2.7 Loop tests | `tests/e2e/loop.test.ts` | S01 to S05 with fakes; restart at each stage | M | `test(e2e): verify the mocked review loop` |

**Exit gate:** approval, changes-required, false-positive, question and failure paths pass, including a restart in each work state.

## Phase 3: Provider integration

Goal: real adapters. Depends on: open items R1 to R9 and the user's Mac.

Detailed plan: [plans/PHASE_3.md](plans/PHASE_3.md).

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 3.1 Security base | `packages/security/src/{env,redact,paths,process}.ts` | Allowlist, token formats, traversal, symlinks, process-group kill | M | `feat(security): add environment, path and process controls` |
| 3.2 Sandbox runner | `packages/security/src/sandbox/{runner,srt}.ts` | Escape tests on Linux and on macOS CI | M | `feat(security): contain child processes` |
| 3.3 Billing guard | `packages/core/src/billing.ts`, health checks in both adapters | API key present, wrong mode, unknown mode, overage, substitution | M | `feat(providers): block unapproved billing and model changes` |
| 3.4 Codex adapter | `packages/provider-codex/src/{adapter,launcher,health,events}.ts` | Against a scripted stand-in executable: events, schema, cancel, crash, limits, release handshake | M | `feat(codex): integrate the Codex SDK` |
| 3.5 Claude adapter | `packages/provider-claude/src/{adapter,tool-policy,health,events}.ts` | As above, plus the path hook and refusal fallback | M | `feat(claude): integrate the Claude Agent SDK` |
| 3.6 Doctor | `apps/cli/src/commands/doctor.ts` | Each finding has a remedy; no secrets in output | S | `feat(cli): diagnose providers and environment` |
| 3.7 Live smoke test | `tests/live/smoke.test.ts` | One call per role, opt-in | S | `test(live): add opt-in provider smoke tests` |

**Exit gate:** adapter tests pass. The user has run the smoke test, or live integration is marked unproven in PROGRESS. R1 to R9 each closed or explicitly carried forward.

## Phase 4: Git and vertical slice

Goal: a real CLI run on a fixture repository. First useful milestone.

Detailed plan: [plans/PHASE_4.md](plans/PHASE_4.md). It splits these tasks into smaller commits.

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 4.1 Git base | `packages/git/src/{exec,refs,preflight}.ts` | Detached, dirty, shallow, missing ref, submodule, odd file names, option-like refs | M | `feat(git): resolve and pin review inputs` |
| 4.2 Worktrees | `packages/git/src/{worktree,checkpoint,inspect,freshness}.ts` | Hooks not run; user's checkout, index and stash byte-identical afterwards | M | `feat(git): implement isolated worktree management` |
| 4.3 Checks | `packages/validation/src/{runner,compare,parsers}.ts` | Timeout, output flood, mutation, baseline against regression, coarse comparison | M | `feat(validation): run contained checks` |
| 4.4 Wiring | `packages/runtime/src/{compose,logging}.ts`, `apps/cli/src/commands/start.ts` | Full run on fixture repositories with the fake provider | M | `feat(orchestrator): run the review and remediation loop` |
| 4.5 Slice tests | `tests/e2e/slice.test.ts`, `tests/fixtures/*` | S01, S02, S03, S10 with real Git and real checks | M | `test(e2e): verify the vertical slice` |

**Exit gate:** `reviewloop start` finishes on a fixture with a seeded defect, and the source workspace is proven unchanged. A real-provider run happens only with the user's authorization.

## Phase 5: Reliability and human input

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 5.1 Questions and approvals | `packages/core/src/human/*`, CLI `questions`, `answer`, `approve` | Restart, repeated topic, double answer, changed subject | M | `feat(approvals): persist questions and resume workflow` |
| 5.2 Notifications | `packages/notifications/src/*` | Dedupe, retry, crash while sending, text escaping | S | `feat(notifications): deliver actionable job notifications` |
| 5.3 Convergence | `packages/core/src/convergence.ts` | Every row of the convergence table; threshold tuning on fixtures | M | `feat(orchestrator): stop loops that do not converge` |
| 5.4 Limits and retries | `packages/core/src/{retry,limits}.ts` | Error classes, reset times, cancellation, sleep gap | M | `feat(core): handle rate limits, timeouts and retries` |
| 5.5 Recovery | `packages/core/src/recovery/*` | Kill the process at C1 to C10 in a real child process, then restart | L | `feat(recovery): reconcile interrupted executions and worktrees` |
| 5.6 Freshness | `packages/core/src/freshness.ts` | Base and source move at each stage | S | `feat(git): detect stale results` |

**Exit gate:** S04 to S09, S11 to S13 pass. No adverse case reaches `READY_TO_MERGE`.

## Phase 6: Daemon and API

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 6.1 Lifecycle | `apps/daemon/src/{main,lock,connection-file,shutdown}.ts` | Second instance refused, stale lock, clean shutdown | M | `feat(daemon): manage a single background instance` |
| 6.2 Auth | `apps/daemon/src/auth.ts` | Missing or wrong token, `Host`, `Origin`, file mode | S | `feat(daemon): authenticate local requests` |
| 6.3 Routes | `apps/daemon/src/routes/*.ts` | Contract test per endpoint; idempotency; errors | L | `feat(daemon): expose the local API` |
| 6.4 Events | `apps/daemon/src/sse.ts`, `packages/api-client/src/*` | Replay, reset, slow client, no gaps under load | M | `feat(daemon): stream replayable events` |
| 6.5 Apply | `packages/git/src/{apply,patch,discard}.ts` | Clean, dirty, moved target, conflict, crash (C10) | M | `feat(git): apply and export verified results` |
| 6.6 Full CLI | `apps/cli/src/commands/*` | Exit codes, JSON output, daemon unreachable | M | `feat(cli): support managing review jobs` |
| 6.7 Service install | `apps/cli/src/commands/daemon/*` | Generated files; manual check on macOS | S | `feat(daemon): install as a user service` |

**Exit gate:** S14 to S16 pass for the CLI, and the daemon survives closing the terminal. **ReviewLoop is usable from the CLI at this point.**

## Phase 7: VS Code and Cursor extension

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 7.1 Connection, commands, status bar | `apps/vscode-extension/src/{extension,connection,commands,status}.ts` | Extension-host tests; workspace trust; multi-root | M | `feat(vscode): connect and control jobs` |
| 7.2 Sidebar, findings, questions, diffs | `apps/vscode-extension/src/views/*` | CSP, hostile text, line mapping when the file changed | L | `feat(vscode): show findings, questions and diffs` |
| 7.3 Package | `.vsix` build | Install in real VS Code and Cursor | S | `build(vscode): package the extension` |

**Exit gate:** installed and exercised in named versions, or marked unverified. Remote workspaces are documented as unsupported unless tested.

## Phase 8: JetBrains plugin

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 8.1 Client and actions | `apps/jetbrains-plugin/src/main/kotlin/**` | Generated client against a recorded API | M | `feat(jetbrains): connect and control jobs` |
| 8.2 Tool window, diffs, questions | same | Platform UI tests | L | `feat(jetbrains): add the review tool window` |
| 8.3 Package | Plugin ZIP | Plugin verifier; install in PyCharm | S | `build(jetbrains): package the plugin` |

**Exit gate:** as Phase 7, for PyCharm.

## Phase 9: Dashboard (optional)

| Task | Files | Tests | Size | Commit |
|---|---|---|---|---|
| 9.1 Session exchange | `apps/daemon/src/dashboard-auth.ts` | Single use, expiry, CSRF | S | `feat(daemon): sign in the local dashboard` |
| 9.2 Pages | `apps/dashboard/src/**` | Playwright: live updates, reconnect, errors, accessibility, both themes | L | `feat(dashboard): add live job monitoring` |

**Exit gate:** UI and reconnect tests pass, and the dashboard imports no engine code.

## Phase 10: Hardening and release

| Task | Tests | Size | Commit |
|---|---|---|---|
| 10.1 Repeat the threat model against the code | Every S-row test in [SECURITY.md](SECURITY.md) exists and passes | M | `docs(security): review implemented controls` |
| 10.2 Fault and load tests | Long loops, large diffs, 1,000 jobs in history | M | `test(e2e): verify failure and load scenarios` |
| 10.3 Live verification on macOS | Full Standard run, authorized by the user | M | `docs: record live verification results` |
| 10.4 Packaging and guides | Clean-machine install following only the docs | M | `docs: document installation, operation and security limitations` |
| 10.5 Review ReviewLoop with itself | Findings handled through the normal loop | S | as needed |

**Exit gate:** the release criteria in [ROADMAP.md](ROADMAP.md#definition-of-done).

## Acceptance matrix

The 16 scenarios from section 14 of the build plan. All live under `tests/e2e/`.

| ID | Scenario | Test file | First passes | Complete in |
|---|---|---|---|---|
| S01 | Clean branch is approved and becomes ready | `s01-clean-approval.test.ts` | 2 | 4 |
| S02 | Seeded defect is found, planned, fixed, tested, verified | `s02-single-fix.test.ts` | 2 | 4 |
| S03 | Several rounds converge with stable finding IDs | `s03-multi-round.test.ts` | 2 | 4 |
| S04 | False positive is rejected with reasons and not re-implemented | `s04-false-positive.test.ts` | 2 | 5 |
| S05 | Question pauses, notifies, survives restart, resumes the right stage | `s05-question-resume.test.ts` | 2 | 5 |
| S06 | Unchanged, oscillating, repeated and exhausted loops stop | `s06-nonconvergence.test.ts` | 5 | 5 |
| S07 | New failures block; old failures need a waiver | `s07-validation-regression.test.ts` | 4 | 5 |
| S08 | Provider errors give actionable states, no silent fallback | `s08-provider-failures.test.ts` | 3 | 5 |
| S09 | Cancel and restart at critical points, no duplicate writes | `s09-crash-recovery.test.ts` | 5 | 5 |
| S10 | Dirty workspace preserved, uncommitted edits disclosed | `s10-workspace-untouched.test.ts` | 4 | 4 |
| S11 | Moved branches invalidate readiness; unsafe apply stops | `s11-stale-and-conflict.test.ts` | 5 | 6 |
| S12 | Concurrency limits, lease expiry | `s12-concurrency.test.ts` | 5 | 5 |
| S13 | Final review finds a regression and re-enters within limits | `s13-final-review-reentry.test.ts` | 2 | 5 |
| S14 | API rejects unauthorized, traversing and unsafe requests; hostile repository gains nothing | `s14-security.test.ts` | 4 | 6 |
| S15 | Clients agree on state, questions, diffs, completion | `s15-client-consistency.test.ts` | 6 | 8 |
| S16 | Patch export and explicit apply, no push or merge | `s16-apply.test.ts` | 6 | 6 |

## Risks

| Risk | Effect | Response |
|---|---|---|
| Subscription use is restricted by a provider | Affected stages stop working | Adapter boundary; `apiKey` mode as an explicit choice |
| Claude cannot run inside an outer Seatbelt sandbox (R3) | Weaker implementer containment | Path hook only, with user approval, or stop for a decision |
| Codex reads outside the repository (R6) | Possible exposure to OpenAI | Stricter profile; trusted repositories only until solved |
| SDKs change quickly | Adapter breakage | Exact pins; stand-in executables; upgrade as its own commit |
| No shell for the implementer lowers fix quality | More iterations | Measure in Phase 4; an opt-in sandboxed shell is the alternative |
| Finding thresholds are wrong | Duplicate findings | Separate by default; tune in Phase 5 |
| No Mac in this environment | macOS defects found late | macOS CI from Phase 1; user check at Phases 3, 6 and 10 |

## Coverage of the build plan

| Build plan section | Where |
|---|---|
| 1 Product, 4 Stack and layout | [ARCHITECTURE.md](ARCHITECTURE.md) |
| 2 Planning documents and research | This directory, [PROVIDER_CAPABILITIES.md](research/PROVIDER_CAPABILITIES.md) |
| 3 Workflow | Design 1 to 5 |
| 5 Providers and authentication | Design 11, [ADR 0004](decisions/0004-provider-adapters.md), [ADR 0005](decisions/0005-auth-and-billing-guard.md) |
| 6 Orchestration and recovery | Design 1 to 3, 6, 7 |
| 7 Contracts and findings | Design 8, 9 |
| 8 Human input and convergence | Design 10, 17 |
| 9 Git | Design 12, [ADR 0007](decisions/0007-worktrees-and-content-identity.md) |
| 10 Configuration and prompts | Design 14, [ADR 0009](decisions/0009-prompt-and-config-trust.md) |
| 11 Daemon, CLI and API | Design 15, 16, [ADR 0008](decisions/0008-daemon-and-local-api.md) |
| 12 Clients | Phases 7 to 9 |
| 13 Security | [SECURITY.md](SECURITY.md) |
| 14 Tests and observability | Acceptance matrix, Design 18 |
| 15 Roadmap, 16 Commits, 17 Done | This file, [ROADMAP.md](ROADMAP.md), [PROGRESS.md](PROGRESS.md) |
