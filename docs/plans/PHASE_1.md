# Phase 1 technical plan: foundations

Detail for tasks 1.1 to 1.6 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-1-foundations). The design it implements is [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) sections 7, 8 and 14.

**Result:** a workspace that builds, lints and tests from a clean clone, containing three libraries: `contracts`, `config` and `storage`. Nothing in this phase runs a job, starts a provider, or touches a reviewed repository.

Contents: [1 Scope](#1-scope) · [2 Verified facts](#2-facts-verified-before-planning) · [3 Design corrections](#3-corrections-to-the-phase-0-design) · [4 Workspace](#4-workspace-task-11) · [5 CI](#5-ci-task-12) · [6 Contracts](#6-contracts-task-13) · [7 Test support](#7-test-support-task-16) · [8 Config](#8-configuration-task-14) · [9 Storage](#9-storage-task-15) · [10 Commits](#10-branches-commits-and-progress) · [11 Exit gate](#11-exit-gate) · [12 Risks](#12-risks)

## 1. Scope

| In | Out, and where it goes |
|---|---|
| Tooling, CI, import boundaries | `core` and its ports: 2.1 to 2.3 |
| Agent reports, events, errors, API requests, job summary | API list and detail responses: 6.3 |
| Shapes of provider health, usage and agent events | `ProviderAdapter` interface: 2.3 |
| Config loading, merging, trust rules, profiles, directories | Prompt files and rendering: 2.4. Reading `.reviewloop.yaml` from Git: 4.1 |
| Full schema `0001` | Repositories for tables whose behavior does not exist yet: [table in 9.5](#95-repositories) |
| Artifact store | Redaction: 3.1. Retention and cleanup: Phase 6 |
| Schema validation of reports | Semantic rules such as contradictory verdicts, or a line range that ends before it starts: 2.2 |

## 2. Facts verified before planning

Checked on 2026-12-23 in a scratch workspace, Linux x64, Node 22.24.0, pnpm 10.28.0.

| Fact | Consequence |
|---|---|
| ESLint 10.17.0 requires Node `^20.19 \|\| ^22.13 \|\| >=24`; Vitest 5.1.2 and dependency-cruiser 18.9.1 accept 22 and 24 | Supported range is `^22.13.0 \|\| ^24.0.0` |
| TypeScript 6.0.3 with `typescript-eslint` 8.77.0 catches a floating promise across packages, also before any build | `lint` can run before `build` |
| A root `tsconfig.json` that references the packages and sets `noEmit` type-checks all tests during `tsc -b` | One command builds and type-checks everything |
| Vitest resolves workspace packages to source through one alias | Tests do not need a build |
| dependency-cruiser follows workspace imports into another package's `dist` | The boundary check runs **after** the build |
| `better-sqlite3` 13.2.0 carries prebuilt binaries for macOS, Linux and Windows inside its npm package, and loads with its install script disabled | No dependency install script is allowed to run |
| WAL and shared-memory files inherit mode `0600` from the database file | Create the database file with `0600` before opening it |
| `VACUUM INTO` accepts an existing empty file and keeps its mode | Synchronous backup with safe permissions |
| `better-sqlite3` rejects an async transaction function and rolls back | No extra guard needed, but it gets a test |
| `yaml` 2.9.1 rejects duplicate keys, and rejects aliases with `maxAliasCount: 0`. A `__proto__` key becomes an ordinary key, which `z.strictObject` rejects | Untrusted YAML can be parsed safely |
| `z.toJSONSchema()` turns `strictObject` with nullable fields into `additionalProperties: false` with every field required | Fits strict structured output. What each provider accepts is still R7 |

## 3. Corrections to the Phase 0 design

Migrations are forward only, so schema gaps are cheapest to fix before `0001` exists. Each row is applied to the design document in the commit that implements it.

| Phase 0 text | Correction | Why |
|---|---|---|
| Node >=22.12 | `^22.13.0 \|\| ^24.0.0` | ESLint 10 |
| Fixtures are the last task | Test support comes before config and storage | Both need temporary directories, a clock and IDs |
| `jobs.resume_attempt_id`, `events.attempt_id`, `finding_history.checkpoint_id`, and `config_hash` on `reviews` and `validation_runs` have no foreign key | Add the foreign keys | A dangling reference would break recovery and audit |
| `artifacts.redacted` defaults to 1 | No default | Forgetting to redact must not record the content as redacted |
| Answers record the client (section 17), but the table has no such column | Add `answers.client` | The design requires it |
| Attempts carry an "idempotency key" (section 4), but the table has none | No column. `(job_id, stage, ordinal)` is the key and is already unique | Avoids two sources of truth |
| Phase 0 commits in PROGRESS refer to a branch that was squash-merged | Refer to the merge commit and pull request | The old hashes are not on `main` |

## 4. Workspace (task 1.1)

```text
package.json  pnpm-workspace.yaml  pnpm-lock.yaml  .nvmrc  .npmrc  .gitattributes
tsconfig.base.json  tsconfig.json  eslint.config.js  .prettierrc.json  .prettierignore
.dependency-cruiser.cjs  vitest.config.ts
packages/<name>/{package.json, tsconfig.json, src/index.ts, test/*.test.ts}
tests/support/   tests/boundaries/
```

A package directory is created by the task that gives it content. There are no empty placeholder packages.

| Setting | Value |
|---|---|
| Modules | ESM, `NodeNext`, target `ES2023` |
| Strictness | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`, `verbatimModuleSyntax`, `isolatedModules` |
| Packages | `composite`, `src` to `dist`, `exports` contains only `.` so deep imports fail |
| Install | Exact versions, `engine-strict`, `ignoredBuiltDependencies` for `better-sqlite3` and `esbuild` |
| ESLint | `strictTypeChecked` with `projectService`; no console in `packages/` |
| Line endings | `eol=lf`, which also keeps migration checksums stable |

Scripts:

| Script | Does |
|---|---|
| `build` | `tsc -b` |
| `test` | `vitest run` |
| `boundaries` | `depcruise packages`, and `apps` once it exists |
| `check` | format check, lint, build, boundaries, test, in that order |

**Import boundaries.** `.dependency-cruiser.cjs` holds the "May import" table from [ARCHITECTURE.md](../ARCHITECTURE.md#packages) as data, for every planned package, and generates one rule per row. A package missing from the table is itself an error. Extra rules: no cycles; nothing unresolvable; `src` never imports `test` or `tests`; `better-sqlite3` only in `storage`; provider SDKs only in their own adapter.

**Tests:** `tests/boundaries/boundaries.test.ts` runs the real rules on small generated trees. It covers `core` importing `storage`, a client importing `core`, an unlisted package, a cycle, `better-sqlite3` outside `storage`, and one allowed import that must pass.

## 5. CI (task 1.2)

`.github/workflows/check.yml`, on pull requests and pushes to `main`.

- Matrix: Ubuntu with Node 22 and 24, macOS with Node 22. `fail-fast: false`, 15-minute timeout.
- `permissions: contents: read`, no secrets, `persist-credentials: false`, superseded runs cancelled.
- Steps: checkout, Node, pnpm at the version in `packageManager`, `pnpm install --frozen-lockfile`, `pnpm check`, then fail if the working tree changed.

## 6. Contracts (task 1.3)

`packages/contracts`, depends on `zod` only. Every schema exports a type of the same name.

| File | Contents |
|---|---|
| `enums.ts` | `JobState` with `WORK_STATES`, `WAITING_STATES`, `TERMINAL_STATES`; `Stage`; `AttemptStatus`; `Severity` with an order; `Category`; `Verdict`; `Disposition`; `FindingStatus`; `CheckOutcome`; `ApprovalKind`; `Effort`; `ProviderId`; `BillingMode` |
| `ids.ts` | Prefix per entity (`job_`, `att_`, `rev_`, `fnd_`, ...) and a schema per prefix, `^job_[ULID]$`. Generation belongs to `core` |
| `errors.ts` | `ReasonCode` (the block reasons), `ProviderErrorKind`, `ApiErrorCode`, `ApiError` |
| `questions.ts` | `AgentQuestion`, `Answer` |
| `review.ts`, `plan.ts`, `implementation.ts` | As in design section 8 |
| `validation.ts` | `CheckResult`, `Waiver` |
| `provider.ts` | `ProviderHealth`, `ProviderCapabilities`, `UsageRecord`, `AgentEvent`, `AgentEventSink` |
| `events.ts` | `EventEnvelope`; `TransitionEvent`, the trigger names in T01 to T32 |
| `job.ts` | `JobSummary`, with `version` and `lastSeq` |
| `api.ts` | `StartJobRequest`, `ResumeRequest` with `Remedy`, `AnswerRequest`, `ApprovalDecisionRequest`, `ApplyRequest`, `page(item)` |
| `json-schema.ts` | `agentOutputSchemas`: JSON Schema for the three agent reports |

Rules:

1. Input objects are strict, so an unknown field is an error.
2. Fields in agent reports are nullable, never optional, because strict structured output needs every field present.
3. `EventEnvelope.type` stays a string, so an older client can skip a new event type.
4. `ProviderHealth` has no field that could hold an email, organization or token.
5. `Remedy` is a tagged union: `RETRY` (optional guidance), `RAISE_LIMIT`, `CHANGE_MODEL`, `ALLOW_OVERAGE`, `KEEP_PARTIAL_WORK`, `DISCARD_PARTIAL_WORK`. Which remedy fits which reason is a transition guard in 2.1.

**Tests**

| Area | Cases |
|---|---|
| Reports | A valid sample of each, built by a function. Then one mutation at a time: missing field, unknown field, wrong enum, wrong version, over a length or count limit, zero line number |
| JSON Schema | Snapshot files for the three reports; a walk over each schema proving every object is closed and lists every property as required |
| States | The three groups are disjoint and together equal `JobState`; `Severity` order |
| API | `apply` without `confirm: true` fails; an answer needs a choice or text; a relative `repoPath` fails |

## 7. Test support (task 1.6)

`tests/support/`, imported only by tests.

| File | Provides |
|---|---|
| `tmp-dir.ts` | `makeTmpDir()`: canonical path (macOS `/tmp` is a symlink), removed when the test ends |
| `clock.ts` | `ManualClock`: `now()`, `advance(ms)` |
| `ids.ts` | `SequentialIds`: valid prefixed ULIDs in increasing order |
| `tmp-repo.ts` | `makeTmpRepo()`: a real Git repository with `git(...args)`, `write(files)`, `commit(message, files)` |

`tmp-repo` ignores the machine's global and system Git config, disables hooks, signing and prompts, and fixes identity and dates, so the same steps give the same commit hash on every machine. That equality is its main test.

## 8. Configuration (task 1.4)

`packages/config`, depends on `contracts`, `yaml`, `zod`.

| File | Responsibility |
|---|---|
| `schema.ts` | One schema per section, and the per-source schemas below |
| `parse.ts` | YAML text to a validated layer; error locations |
| `merge.ts` | Pure merge of validated layers |
| `trust.ts` | Pure tightening by the repository file |
| `profiles.ts` | Built-in and custom profiles |
| `paths.ts` | Config, data and log directories per platform |
| `load.ts` | Reads files, applies the steps in order, returns the result |
| `canonical.ts` | Canonical JSON and SHA-256 |

### 8.1 Shape

Starts from section 10 of the build plan, with the changes in design section 14.

| Section | Keys | Default |
|---|---|---|
| `agents.<role>` | `provider`, `model`, `requestedModel`, `effort`, `prompt`; `finalVerification` adds `policy: off \| risk-based \| always` | Standard profile |
| `providers.<id>` | `billingMode` | `subscription` |
| `workflow` | `maxIterations`, `maxRepeatedFindingAttempts`, `maxConcurrentJobs`, `minimumActionableSeverity` | 5, 2, 1, medium |
| `limits` | `maxChangedFiles`, `maxChangedLines`, `maxFinalReviews`, `jobActiveTime` | 40, 1500, 2, 4h |
| `timeouts` | `review`, `planning`, `implementation`, `check`, `setup`, `healthProbe` | 30m, 30m, 45m, 15m, 15m, 20s |
| `riskTriggers` | `iterations`, `changedLines`, `changedFiles`, `severity` | 2, 400, 15, high |
| `findings` | `sameThreshold`, `possibleDuplicateThreshold` | 0.85, 0.60 |
| `validation` | `allowWaivingNewFailures` | false |
| `setup`, `checks` | `name`, `argv` or `shell: true` with `command`, `network`, `env` (names only), `timeout`, `required` | empty |
| `riskPaths`, `testGlobs` | glob lists | short built-in lists |
| `git` | the six keys of the build plan | fixed, see below |
| `notifications` | the four keys of the build plan | true |
| `sandbox` | `mode: enforced` | the only value until 3.2 |

- `git` values are fixed: worktrees and checkpoints on; push, merge and apply off. Any other value is an error, so nobody believes they enabled an unsupported feature.
- Durations are written `20s`, `15m`, `4h` and stored as milliseconds. Severities are written in lower case.
- Every profile must define a final reviewer, even with `policy: off`, because a repository may force that review.
- Section schemas carry **no defaults**. A default inside a layer would silently override the layer below it. All defaults live in `config/defaults.yaml`.

### 8.2 Who may set what

Each source has its own strict schema. A forbidden key is an error naming the file and key, not a silently ignored line.

| Source | May set | May not set |
|---|---|---|
| Built-in defaults | everything | |
| Built-in or custom profile | `agents`, `workflow`, `limits`, `timeouts`, `riskTriggers` | `providers`, `sandbox`, commands. A job flag selects the profile, so it must not be able to change billing |
| User config, and the user's file for one repository | everything | |
| `.reviewloop.yaml` | the keys in 8.3 | everything else |
| `start` flags | `workflow`, `limits`, `timeouts`; model, effort and final policy per agent | `providers`, `sandbox`, prompts, commands |

### 8.3 Merge and trust

1. The profile name comes from the flag, else the repository-specific user file, else user config, else `standard`.
2. Merge defaults, profile, user config, repository-specific user file. Objects merge by key; scalars and **arrays replace**.
3. Tighten with `.reviewloop.yaml`.
4. Apply flags. They come from the user, so they may exceed what the repository asked for.
5. Check the whole: unique command names, thresholds in order.
6. Freeze and hash.

| Repository key | Rule |
|---|---|
| `workflow.maxIterations`, `workflow.maxRepeatedFindingAttempts`, `limits.*`, `timeouts.*` except `healthProbe`, numeric `riskTriggers.*` | Lower value wins |
| `workflow.minimumActionableSeverity`, `riskTriggers.severity` | Lower severity wins |
| `riskPaths` | Union |
| `agents.finalVerification.policy` | Stricter wins: `off` < `risk-based` < `always` |
| `checks` naming a trusted check | `required: true` applies. A different command is ignored with a notice |
| other `checks`, and `setup` | Returned as **proposals**, kept apart from runnable commands |

A looser value is ignored with a notice. Proposals accept only `name`, `argv`, `timeout` and `required`: no shell string, network flag or environment names.

```ts
export interface ResolvedConfig {
  readonly config: EffectiveConfig;
  readonly proposals: readonly CommandProposal[]; // not runnable without approval
  readonly notices: readonly ConfigNotice[];
  readonly hash: string; // SHA-256 of canonical JSON of config and proposals
}
export function loadConfig(input: {
  configDir: string;
  builtinDir?: string;
  repositoryId?: string;
  repositoryFile?: string; // text of .reviewloop.yaml at the base commit
  profile?: string;
  overrides?: unknown;
}): ResolvedConfig;
```

### 8.4 Failure behavior

`ConfigError` has a `code` and a list of `{source, path, line, message}`. Messages never include values or source lines, because a user may have pasted a secret. Files over 64 KiB, aliases, duplicate keys and multiple documents are rejected. Profile names and repository IDs are checked against a pattern before they become file names. A custom profile cannot reuse a built-in name. A missing user file is normal; an unreadable one is an error.

### 8.5 Tests

- **Precedence:** one key set in every source, removing sources from the top one at a time.
- **Trust:** every row of 8.3 in both directions, and every forbidden key. A property-style test over generated repository files checks that no limit rises, no command becomes runnable, and `agents.*.model`, `providers`, `sandbox` and prompts do not change.
- **Profiles:** all three built-ins load and match the table in design section 14; shadowing and traversal names fail.
- **Hash:** key order does not matter; any effective change does.
- **Parsing:** duplicate key, alias, `__proto__`, oversize, bad duration, null section, two documents. A planted secret appears in no error.
- **Paths:** macOS, Linux, XDG set, XDG relative (ignored, as the XDG rules require).

## 9. Storage (task 1.5)

`packages/storage`, depends on `contracts`, `better-sqlite3`, `zod`. The driver's types are not exported.

```ts
export function openStorage(options: { dataDir: string; now: () => number }): Storage;
export interface Storage {
  tx<T>(fn: () => T): T; // BEGIN IMMEDIATE; synchronous only; nested calls use savepoints
  readonly artifacts: ArtifactStore;
  readonly jobs: JobRepository; // and the others in 9.5
  close(): void;
}
```

IDs and times are passed in by the caller. Storage never reads the clock for a stored value except `applied_at` and backup names, through `now`.

### 9.1 Opening

1. Create the data directory with `0700`, and set that mode if it is looser.
2. Create `reviewloop.db` with `0600`, and set that mode if it is looser.
3. Set `journal_mode=WAL`, `synchronous=FULL`, `busy_timeout=5000`; read each back and fail if it did not take effect.
4. Migrate. Then set `foreign_keys=ON` and verify it.

One process owns the database. The instance lock that enforces this arrives in 6.1; until then a second process is limited by SQLite locking and the version checks in 9.4.

### 9.2 Migrations

| Situation | Result |
|---|---|
| Fresh database | Apply all |
| Already current | No change and no backup |
| Pending migrations on an existing schema | Back up to `backups/reviewloop-v<from>-<time>.db` (`0600`), then apply |
| An applied file has a different checksum | `MIGRATION_CHANGED`, nothing written |
| Database newer than the code | `SCHEMA_TOO_NEW`, nothing written |
| A migration fails | It is rolled back; earlier ones stay; the error names it |

Files are `migrations/NNNN_name.sql`, contiguous from 1, with SHA-256 checksums. Each runs in its own immediate transaction with foreign keys off, as SQLite requires for table rebuilds, and must pass `foreign_key_check` before commit. Version is read again inside the transaction, so two processes cannot apply the same file.

### 9.3 Artifacts

`put({content, kind, truncated, redacted, createdAt})` hashes, writes a temporary file, flushes it, renames it to `artifacts/<aa>/<sha256>`, flushes the directory, then inserts the row. `get(hash)` checks the hash of what it reads.

- A crash can leave a file without a row. That is harmless, and a repeated `put` repairs it. A row without a file cannot result from a crash.
- `redacted` is required. If the same bytes are stored twice, the row keeps the cautious value: redacted only if both were, truncated if either was.
- A hash is checked against `^[0-9a-f]{64}$` before it becomes a path.

### 9.4 Rules the repositories enforce

| Rule | Mechanism |
|---|---|
| Lost update | `jobs.update(id, expectedVersion, patch)` throws `VERSION_CONFLICT` if no row changed |
| Gapless `job_seq` | Next number is read and written in the same immediate transaction; `events.append` outside `tx` throws |
| Fencing | `leases.acquire` returns an epoch that rises on every acquisition. `leases.assertHeld` inside the write transaction throws `LEASE_LOST` for an old epoch or expired lease |
| Epoch never restarts | Release expires the row and does not delete it |
| One active attempt per job | Partial unique index |
| Notification sent once per subject | `outbox.enqueue` ignores an existing dedupe key and reports that it did |
| A job runs under the configuration it was started with | `job_configs` stores the hashed text; `put` and `get` both check the hash |
| Stored JSON is valid | Parsed with its schema on read; failure is `ROW_INVALID`, never a cast |

Error codes: `SCHEMA_TOO_NEW`, `MIGRATION_CHANGED`, `MIGRATION_FAILED`, `PRAGMA_REJECTED`, `VERSION_CONFLICT`, `LEASE_LOST`, `NOT_FOUND`, `NOT_IN_TRANSACTION`, `ROW_INVALID`, `ARTIFACT_MISSING`, `ARTIFACT_CORRUPT`.

### 9.5 Repositories

All 30 tables are created now. Typed access is added with the behavior that uses it, so no unused query code is written on a guess.

| Tables | Repository written in |
|---|---|
| `repositories`, `job_configs`, `jobs`, `leases`, `iterations`, `stage_attempts`, `events`, `outbox`, `artifacts`, `schema_migrations` | Phase 1 |
| `prompt_versions` | 2.4 |
| `findings`, `finding_history`, `finding_links` | 2.5 |
| `reviews`, `remediation_plans`, `implementation_reports`, `provider_sessions`, `usage_records` | 2.6 |
| `questions`, `answers` | 2.6 for the pause in the mocked loop, completed in 5.1 |
| `checkpoints`, `validation_runs`, `check_results` | 4.2 to 4.4 |
| `waivers`, `approvals`, `audit_log` | 5.1 |
| `idempotency_keys`, `apply_operations`, `settings` | 6.3, 6.5 |

### 9.6 Tests

- **Migration:** every row of 9.2, using temporary migration directories; the backup opens and holds the old data; a failing migration leaves no trace.
- **Schema agreement:** values in each `CHECK (... IN ...)` equal the matching contract enum, read from `sqlite_master`. This catches drift between SQL and TypeScript.
- **Constraints:** a waiting state without `resume_state`, a second active attempt, a duplicate `job_seq`, a missing foreign key, a wrong type in a strict table.
- **Atomicity:** job update, event and outbox row in one `tx` that throws at the end leave no trace; an async function is rejected and rolled back.
- **Concurrency:** two connections: version conflict; lease taken after expiry; the old holder's write refused.
- **Artifacts:** round trip, duplicate, tampered file, missing file, malformed hash, file modes.
- **Reopen:** data survives closing and opening.

## 10. Branches, commits and progress

- This plan is committed on `claude/sweet-dirac-up03sv`, before any code.
- Building happens on `claude/phase-1-foundations`, which starts from the plan. One pull request to `main` contains both.
- `pnpm check` passes on every commit from 1 on. Every commit is pushed when made.
- Each commit from 2 on adds the previous commit's hash and result to [PROGRESS.md](../PROGRESS.md). A commit cannot contain its own hash.

| # | Task | Commit |
|---|---|---|
| 0 | Plan | `docs: add the Phase 1 technical plan` |
| 1 | 1.1 | `chore: initialize monorepo and development tooling` |
| 2 | 1.2 | `ci: run checks on Linux and macOS` |
| 3 | 1.3 | `feat(contracts): define enums, identifiers and errors` |
| 4 | 1.3 | `feat(contracts): define agent reports and their JSON Schema` |
| 5 | 1.3 | `feat(contracts): define events, job, provider and API shapes` |
| 6 | 1.6 | `test: add fixture repositories and deterministic helpers` |
| 7 | 1.4 | `feat(config): define configuration, defaults and profiles` |
| 8 | 1.4 | `feat(config): load and merge trusted configuration` |
| 9 | 1.4 | `feat(config): let repository files only tighten policy` |
| 10 | 1.5 | `feat(storage): open and migrate the SQLite database` |
| 11 | 1.5 | `feat(storage): add the content-addressed artifact store` |
| 12 | 1.5 | `feat(storage): add transactional repositories` |
| 13 | Gate | `docs: record Phase 1 results and local setup` |

Fixes found later are separate commits. History is not rewritten.

## 11. Exit gate

- [ ] From a fresh clone: `pnpm install --frozen-lockfile && pnpm check` passes on Linux
- [ ] CI passes on Linux (Node 22, 24) and macOS (Node 22)
- [ ] The boundary test shows a forbidden import fails
- [ ] The test list in sections 4 to 9 exists and passes, with no network, credentials or provider binary
- [ ] Schema `0001` matches the design document, checked by comparing the two texts
- [ ] README explains local setup; PROGRESS records results and anything unverified

Work then stops for the user's go-ahead on Phase 2.

## 12. Risks

| Risk | Response |
|---|---|
| macOS differs (symlinked temp directory, case-insensitive disk, file modes) | macOS in CI from commit 2; canonical paths in test support |
| Too much is fixed in contracts before anything uses them | Only shapes the design specifies; responses wait for 6.3. Changes stay cheap until data is stored, at the end of Phase 2 |
| `0001` needs a change during Phase 2 | It may be edited until the first build that a user runs (Phase 4). After that, only new files |
| Built-in config is read from the repository's `config/` directory, which a packed install will not have | `builtinDir` is a parameter; Phase 10 packaging sets it |
