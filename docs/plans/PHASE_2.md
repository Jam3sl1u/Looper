# Phase 2 technical plan: deterministic engine

Detail for tasks 2.1 to 2.7 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-2-deterministic-engine). The design it implements is [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) sections 1 to 6, 8 to 11, 14 and 17.

**Result:** the full review loop runs in tests on real SQLite and survives a crash at any point. It uses fake providers, fake Git and fake checks, so it still cannot review a branch.

Contents: [1 Scope](#1-scope) · [2 Design corrections](#2-corrections-to-the-design) · [3 Packages and ports](#3-packages-and-ports) · [4 Pure rules](#4-pure-rules) · [5 Prompts](#5-prompts-24) · [6 Storage](#6-storage-additions) · [7 Engine](#7-engine-23-26) · [8 Loop tests](#8-loop-tests-27) · [9 Commits](#9-branches-commits-and-progress) · [10 Exit gate](#10-exit-gate) · [11 Risks](#11-risks)

## 1. Scope

| In | Out, and where it goes |
|---|---|
| Transitions T01 to T33, all of them, as pure code | Engine triggers for `APPROVAL_GRANTED`/`DENIED` (5.1), `RESET_REACHED` (5.4), `REFS_RESTORED` and T18 while idle (5.6), `RESULT_APPLIED` (6.5) |
| Gate G1 to G8, semantic rules, finding identity and lifecycle | Waivers: the gate accepts them, nothing can create one until 5.1 |
| Stops: iterations, repeated finding, final review limit, disputes | Oscillation, broad edit, active time (5.3) |
| Questions: raise, answer, resume | Notification delivery (5.2). Phase 2 fills the outbox only |
| Restart and crash recovery against fakes | Killing real processes, C1 to C10 (5.5) |
| Prompt files, rendering, versions | `prompts preview` command (6.6), conventions files (4.4) |
| Ports for workspace and checks, with test fakes | Real implementations (4.1 to 4.3) |

Where automation is missing, the job **stops and waits**. It never continues on a guess: a transient error gives `BLOCKED` (`PROVIDER_ERROR`), and an edit outside the plan gives `AWAITING_APPROVAL`, where only cancel works until 5.1.

## 2. Corrections to the design

Planning found these gaps or contradictions. Each is applied to `TECHNICAL_DESIGN.md` in the commit that implements it. Schema `0001` may still be edited until Phase 4.

| # | Current text | Correction | Why |
|---|---|---|---|
| D1 | `INFEASIBLE` goes "back to the planner", but no transition allows it | Add **T33** `IMPLEMENTING` → `PLANNING`, event `PLAN_INFEASIBLE`, once per iteration. The second time is a question to the user | Otherwise illegal |
| D2 | Unique index: one final review per tree | Only for conclusive reviews (`effective_verdict` ready or changes required) | A final review that asks a question must run again on the same tree |
| D3 | Resuming always makes a new attempt | If a limit stopped the job **after** a conclusive review, resuming reuses that review | A rerun costs quota and could give another verdict |
| D4 | Repository lease held from T01 until T17 or T32 | Repository and worktree leases are held only while the engine works on the job | A job waiting for an answer would block its repository for days |
| D5 | Adapter returns validated `T` | Adapter returns `unknown`; only the engine validates. The request gains `role`; `onSpawn` accepts `null` when there is no process | One place for schema rules, semantic rules and repair |
| D6 | Report and checkpoint are stored together | Store the implementation report **before** the checkpoint commit | Otherwise recovery C5 adopts a commit whose report is lost |
| D7 | `REOPENED` always needs new evidence | Only from `VERIFIED`, `REJECTED`, `DEFERRED`. From `RESOLVED`, "still present" is enough | A failed fix would stay marked as fixed |
| D8 | A reviewer can reopen anything | A finding the **user** rejected or deferred stays closed for the job | "Never ask the same question again" |
| D9 | No path from `OPEN` or `VALIDATED` to fixed | Allow it when a checkpoint is newer than the last report of the finding | One fix can remove two findings |
| D10 | An unmentioned or `NOT_ASSESSED` finding makes the verdict "changes required" | Omission always needs repair. `NOT_ASSESSED` on a blocking finding needs repair when the verdict is ready | It would send an already fixed finding back to planning |
| D11 | Validation findings are treated like others | Only the engine closes them, when the check passes. The planner may answer `VALID` or `NEEDS_CLARIFICATION` only | A model must not argue a failing check away |
| D12 | Missing checks are found at the gate | Also test in `INITIALIZING` | Do not spend a whole review first |
| D13 | Remedy "fix configuration, then resume" | Remedies fix the environment. Changed configuration needs a new job, because a job's configuration is frozen | The current text cannot work |
| D14 | Prompts are "frozen" with nowhere to record it | The hashed job configuration includes the hash of every prompt | Results then depend on prompts too |
| D15 | Checkpoints, validation runs and check results get repositories in Phase 4 | Now | The loop and its restart tests need them |

## 3. Packages and ports

New: `packages/core`, `packages/provider-fake`. Changed: `config`, `storage`, `contracts` (`PLAN_INFEASIBLE`).

```text
packages/core/src/
  ports/      store, records, workspace, checks, provider, prompts, system (clock, ids, random), config
  machine/    table, transition, remedies, effects
  findings/   fingerprint, similarity, match, lifecycle
  rules/      review, plan, implementation (semantic rules), verdict, failures
  gate.ts     risk.ts   convergence.ts
  engine/     engine, scheduler, runner, commit, attempts, agent-stage, context, recovery, stages/*
packages/provider-fake/src/   adapter, script
prompts/      initial-review, remediation-planning, implementation, follow-up-review,
              final-verification, shared-constraints  (.md)
tests/support/engine/         fake-workspace, fake-checks, harness, crash
```

- `core` depends on `contracts`, `zod`, `picomatch` 4.0.7 (`dot: true`). Node's own `path.matchesGlob` does not match hidden directories, so it would miss risk paths.
- `core` exports `.` and `./ports`. Adapters import only `@reviewloop/core/ports`, which `.dependency-cruiser.cjs` already enforces. `vitest.config.ts` needs an alias for the subpath, and `tsconfig.json` the new references.
- **Records and repository interfaces move** from `packages/storage/src/repositories/*` to `core/src/ports`. Storage implements them. SQL and behavior stay the same.
- `core` cannot import `config`, so `ports/config.ts` defines the subset the engine reads and validates it when loading the frozen JSON. A test in `tests/` proves `EffectiveConfig` still fits.

| Port | Operations |
|---|---|
| `Store` | `tx`, artifacts, one repository per table |
| `Workspace` | `resolvePins`, `prepare` (create or adopt), `snapshot` (HEAD, tree, dirty, refs digest, HEAD's attempt trailer), `changes`, `diff`, `checkpoint`, `discardChanges`, `currentRefs`, `locationMap` |
| `CheckRunner` | `run({kind, commands, tree, ...}, signal)` → sandbox name and results |
| `ProviderAdapter` | Design section 11 with D5. Failures are a `ProviderError` with `kind` and `resetsAt` |
| `PromptRenderer` | `render({role, variables, context, untrusted})` → `{system, task}` |
| `Clock`, `IdSource`, `RandomSource` | `now`, `sleep(ms, signal)`; `next(kind)`; boundary tokens |

## 4. Pure rules

### 4.1 State machine (2.1)

`transition(job, event)` returns `{to, patch, effects}`, or `ILLEGAL_TRANSITION`, or `GUARD_FAILED` with the guard's name. It reads no clock and no database.

- Rules are a data table: ID, from, event, guard, target. Events carry the facts their guards need, such as the effective verdict or the count of open blocking findings.
- `GATE_PASSED` requires a `GatePass`, a branded type that only `evaluateGate` creates.
- Effects are data: `OPEN_ITERATION`, `NOTIFY`, `STOP_RUN`. **Running a stage is not an effect.** The runner derives it from the stored state, so a lost effect cannot strand a job.
- `remedies.ts` maps each reason code to its allowed remedies. Raising a limit must actually raise it.

**Tests**
- One test per T01 to T33; every other state and event pair is rejected.
- The table equals the one in the design document, by parsing that document as `packages/contracts/test/design-doc.ts` does.
- Property test over random event sequences: only T15 enters `READY_TO_MERGE`; terminal states never change; a suspended job always has a resume state and returns exactly there.

### 4.2 Findings (2.5)

- **Fingerprint and score** as in design section 9. Similarity is Jaccard over normalized words. Two findings without a file do not count as "same file".
- **Matching** follows ADR 0010 and is one to one: two reported findings never merge into one existing finding. The second becomes its own finding, linked as a possible duplicate.
- **Severity and blocking only rise** when a finding is reported again. Blocking is cleared only by an accepted dispute or the user.
- **Disputes** leave the status unchanged and add a history row. Accepted: `REJECTED`. Rejected twice: `NEEDS_INPUT` plus a question with the choices fix, reject, defer.

**Tests:** moved code, renames, near duplicates kept apart, exactly 0.60 and 0.85, two reports competing for one finding, every legal and illegal status change, user decision not reopened. Property: matching never loses a reported finding.

### 4.3 Report rules and gate (2.2)

Each checker returns either a decision or a list of repair messages for the agent.

| Report | Repair needed when |
|---|---|
| Review | Wrong tree hash; unknown finding ID; an open finding omitted; same finding both fixed and reported; `FIXED` without a newer checkpoint; dispute answer for an undisputed finding; changes required with nothing actionable; `NEEDS_INPUT` without a question; bad path or line range |
| Plan | A finding omitted or unknown; valid finding without a target, or target without a valid finding; `NEEDS_CLARIFICATION` without a question; bad `duplicateOf`; dispute of a check failure or of a user decision; bad path |
| Implementation | Unknown finding ID; bad path |
| Any | Blocking question on a topic already answered |

- A report with a blocking question is **inconclusive**: it is stored, but changes no finding except to mark the ones it asks about.
- `BLOCKED` from a reviewer becomes a question to the user.
- `evaluateGate()` returns every failed rule and one next step. Order: G1, G8, G4, G2, G3, G6, G5, G7. Stale content is therefore found before a final review is paid for.
- `needsFinalReview()` applies the four risk triggers.

**Tests:** each row alone; each G rule alone and in pairs; a wrong tree or configuration hash on any input can never pass.

## 5. Prompts (2.4)

`packages/config/src/prompts/{load,template,render,freeze}.ts`

1. **Lookup:** `<config>/repos/<id>/<path>`, then `<config>/<path>`, then built-in. The existing file checks in `files.ts` are reused (size, regular file).
2. **Variables** are only engine values of a safe type: `iteration`, `maxIterations`, `sourceCommit`, `baseCommit`, `mergeBase`, `minimumSeverity`. Text from the repository can never enter the trusted part. `\{{name}}` gives literal braces. Unknown variables fail when the job starts, not in the middle.
3. **Parts:** `system` holds the prompt, otherwise unchanged, then `shared-constraints.md`. `task` holds the context, then untrusted sections between random markers. A marker that occurs in the content is replaced by a new one.
4. **Size:** an untrusted section keeps at most 200 KB, head and tail, and says that it was cut.
5. **Freeze:** `freezeJobConfig(resolved, prompts)` gives the canonical JSON and hash of configuration, proposals and prompt hashes. Contents go to `prompt_versions`.

Follow-up and final reviews have their own prompt files, not variants of the first one.

**Tests:** precedence; missing, unknown and escaped variables; a value containing `{{x}}` is not expanded; user text byte-identical; forged markers; truncation; any prompt change changes the hash; a snapshot of each rendered role.

## 6. Storage additions

Repositories for `prompt_versions`, `findings`, `finding_history`, `finding_links`, `reviews`, `remediation_plans`, `implementation_reports`, `provider_sessions`, `usage_records`, `questions`, `answers`, `checkpoints`, `validation_runs`, `check_results`, and `approvals` (insert and read). They use `decode`, `assignments` and `requireTx` from `packages/storage/src/rows.ts`. D2 changes one index in `0001_init.sql` and in the design document.

**Tests:** round trip and constraints per table; second answer refused; a second open question on one topic refused; two inconclusive final reviews allowed, two conclusive ones refused.

## 7. Engine (2.3, 2.6)

```ts
export function createEngine(deps: EngineDeps): Engine;
interface Engine {
  start(request: NewJobRequest): JobRecord; // refuses if the data notice was not accepted
  pause(jobId: string): JobRecord;
  resume(jobId: string, remedy?: Remedy): JobRecord;
  cancel(jobId: string): JobRecord;
  answer(questionId: string, answer: AnswerRequest, by: Actor): JobRecord;
  accept(jobId: string): Promise<JobRecord>; // checks refs again first
  run(signal: AbortSignal): Promise<void>; // reconciles, then schedules
}
```

`resume` supports `RETRY` and `RAISE_LIMIT`. Other remedies return `REMEDY_UNSUPPORTED` until their phase.

**Commit.** One function writes every state change. In one immediate transaction it asserts the leases, reloads the job, checks that the attempt is still active, runs `transition`, and writes the results, job row, event and outbox. If a pause or cancel came first, the agent's result is discarded and the attempt is `CANCELLED`.

**Scheduler.** Resumed jobs first, then queued ones, oldest first, up to `maxConcurrentJobs`. One runner per job; a new run waits until the old one has stopped. Leases last 60 s and are renewed every 20 s. A lost lease aborts the run without writing.

**Agent stage** (design section 4):

1. Check health: login, billing mode, model, effort. Render the prompt and store it as an artifact, marked unredacted.
2. `PREPARED`; `RUNNING` on spawn; timeout from the configuration.
3. Validate schema, then semantics. Repair at most twice: in the same session if the adapter supports it, else as a full new call with the errors.
4. Served model differs: `MODEL_SUBSTITUTED`. Read-only stage changed anything: `POLICY_VIOLATION`.
5. Commit results and transition together.

Agent message text is **not stored** in this phase, because redaction arrives in 3.1. Sessions and usage are stored; missing usage stays null.

**Write stage.** Before running, restore the last checkpoint and save leftover edits as an artifact. After it: store the report, compare the real changes with the plan (test globs allowed), commit the checkpoint, then commit the transition. An empty diff counts as an attempt.

**Validation.** A failure whose signature was in the baseline is pre-existing. A new one becomes a blocking finding.

**Restart.** Leases of a dead engine expire, then:

| Found | Action |
|---|---|
| Read-only, check or preparation stage active | Attempt `INTERRUPTED`; run the stage again |
| Implementation, HEAD has this attempt's trailer | Adopt the checkpoint; do not run the agent again |
| Implementation, dirty, HEAD is the last checkpoint | Save the diff, restore, new attempt |
| Anything else | `BLOCKED` (`AMBIGUOUS_STATE`); change nothing |
| Waiting state | Unchanged |

**Fake provider.** Answers from a script per role: a report, raw malformed output, a `ProviderError`, a delay or a hang. An answer can be a function of the current files, so a rerun after a crash gives the same result. It records its own ID as `fake`.

**Tests:** atomicity of commit; pause and cancel in every work state, including at the moment a result arrives; repair succeeds on the 1st and 2nd retry and stops after that; each `ProviderErrorKind`; timeout; lease loss; two jobs with one slot; an answered topic is not asked again.

## 8. Loop tests (2.7)

In `tests/e2e/`, on real SQLite, real configuration and real prompt files.

| File | Shows |
|---|---|
| `s01-clean-approval` | Ready after one review; 1 agent run |
| `s02-single-fix` | Finding, plan, fix, checks, verified; 1 + 3N runs |
| `s03-multi-round` | Three rounds, stable finding IDs |
| `s04-false-positive` | Dispute accepted; dispute maintained twice goes to the user; never implemented |
| `s05-question-resume` | Pause in each agent stage, restart, answer, resume in the same stage with the answer |
| `s13-final-review-reentry` | Final review finds a defect; loop continues within limits |
| `loop-failures` | Provider failures, invalid output, infeasible plan, new and old check failures, moved refs, limits. None reaches ready |
| `crash-sweep` | See below |

**Crash sweep.** Run the S02 and S05 scenarios once and count every store transaction and every port call. Then repeat the scenario once per position, crashing just before or just after it, and restart on the same database. Each run must end in the same state and tree, with no duplicate checkpoint, finding, question or notification. This covers a restart in every work state without choosing the points by hand.

## 9. Branches, commits and progress

- The plan is committed and pushed on `claude/ecstatic-faraday-s2mbwx`, before any code.
- Building happens on **`claude/phase-2-deterministic-engine`**, started from the plan commit. One pull request to `main` contains both. Merging is up to the user.
- `pnpm check` passes on every commit from 1 on. Each commit is pushed when made and adds the previous commit's hash and result to `docs/PROGRESS.md`.
- Findings come before the gate, because the report rules use their lifecycle.

| # | Task | Commit |
|---|---|---|
| 0 | Plan | `docs: add the Phase 2 technical plan` |
| 1 | 2.3 | `refactor(storage): move records and interfaces to core ports` |
| 2 | 2.1 | `feat(core): define the job state machine` |
| 3 | 2.5 | `feat(core): track finding identity and lifecycle` |
| 4 | 2.2 | `feat(core): check agent reports for contradictions` |
| 5 | 2.2 | `feat(core): evaluate readiness from exact content` |
| 6 | 2.3 | `feat(core): add provider, workspace and check ports with a fake provider` |
| 7 | 2.4 | `feat(config): render versioned prompts` |
| 8 | 2.4 | `feat(config): add built-in prompts and freeze them with the job` |
| 9 | 2.6 | `feat(storage): store findings, reports, questions and checks` |
| 10 | 2.6 | `feat(core): commit transitions atomically and schedule jobs` |
| 11 | 2.6 | `feat(core): run agent stages with validation and repair` |
| 12 | 2.6 | `feat(core): run the review and remediation loop` |
| 13 | 2.6 | `feat(core): ask questions, pause, resume and cancel` |
| 14 | 2.6 | `feat(core): reconcile interrupted jobs` |
| 15 | 2.7 | `test(e2e): verify the mocked review loop` |
| 16 | 2.7 | `test(e2e): crash and restart at every step` |
| 17 | Gate | `docs: record Phase 2 results` |

Fixes found later are separate commits. History is not rewritten.

## 10. Exit gate

1. From a fresh clone on Linux: `pnpm install --frozen-lockfile && pnpm check` passes. No network, credentials or provider binary is needed.
2. CI passes on Linux (Node 22, 24) and macOS (Node 22).
3. Approval, changes required, false positive, question and failure paths pass, and the crash sweep passes at every position.
4. No failure test reaches `READY_TO_MERGE`.
5. Break the code on purpose, as in Phase 1: skip a gate rule, drop the attempt check in commit, store the report after the checkpoint, merge two findings. A test must catch each one.
6. The transition table and schema equal the design document. README and PROGRESS say what is simulated.

Work then stops for the go-ahead on Phase 3.

## 11. Risks

| Risk | Response |
|---|---|
| Fakes behave better than real Git and providers | The port contracts state required behavior; Phases 3 and 4 run the same scenarios on real adapters |
| The engine grows into one large file | Rules stay pure in their own modules; each stage is one file; only `commit` changes state |
| Crash sweep is slow or flaky | Manual clock and scripted agents, no real waiting. If too slow, `pnpm check` runs a fixed subset, CI runs all, and PROGRESS says so |
| Strict repair rules reject usable reports from real models | Rules are data-driven and messages say what to fix. Measure in Phase 3 |

**Carried forward:** `.reviewloop.yaml` is read at the base commit when a job is created, but refs are pinned later, in `INITIALIZING`. Task 4.4 must confirm that both used the same commit. `CHANGE_MODEL` changes the frozen configuration and is designed in 3.3.
