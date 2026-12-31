# Technical design

The behavior ReviewLoop must have. Structure is in [ARCHITECTURE.md](ARCHITECTURE.md), threats in [SECURITY.md](SECURITY.md), build order in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

Contents: [1 States](#1-job-states) · [2 Transitions](#2-transitions) · [3 State behavior](#3-pause-cancel-and-crash-behavior) · [4 Stages](#4-stage-algorithms) · [5 Gate](#5-readiness-gate) · [6 Recovery](#6-persistence-and-recovery) · [7 Schema](#7-database) · [8 Contracts](#8-contracts) · [9 Findings](#9-findings) · [10 Convergence](#10-convergence) · [11 Providers](#11-provider-port) · [12 Git](#12-git) · [13 Checks](#13-checks) · [14 Config](#14-configuration-and-prompts) · [15 API](#15-local-api) · [16 CLI](#16-cli) · [17 Notifications](#17-questions-and-notifications) · [18 Observability](#18-observability)

## 1. Job states

| Kind | States |
|---|---|
| Work | `INITIALIZING` `AUTHENTICATING` `PREPARING_WORKTREE` `BASELINE_VALIDATION` `INITIAL_REVIEW` `PLANNING` `IMPLEMENTING` `VALIDATING` `FOLLOW_UP_REVIEW` `FINAL_VERIFICATION` |
| Waiting | `QUEUED` `AWAITING_HUMAN_INPUT` `AWAITING_APPROVAL` `PAUSED` `RATE_LIMITED` `STALE` `BLOCKED` `READY_TO_MERGE` |
| Terminal | `COMPLETED` `FAILED` `CANCELLED` |

- `READY_TO_MERGE` means every local gate passed and the result awaits the user. The completion notification fires here. It says nothing about GitHub checks or approvals.
- `COMPLETED` means the user applied or accepted the result.
- `BLOCKED` needs a user remedy and can resume. `FAILED` cannot resume; its worktree and records remain.
- A job that enters a waiting state from work stores `resume_state` and, where one exists, `resume_attempt_id`. Resuming always returns to that exact state. A `STALE` job always stores `FINAL_VERIFICATION`, so the gate runs again.

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> INITIALIZING
    INITIALIZING --> AUTHENTICATING
    AUTHENTICATING --> PREPARING_WORKTREE
    PREPARING_WORKTREE --> BASELINE_VALIDATION
    BASELINE_VALIDATION --> INITIAL_REVIEW
    INITIAL_REVIEW --> PLANNING: changes required
    INITIAL_REVIEW --> FINAL_VERIFICATION: ready
    PLANNING --> IMPLEMENTING
    PLANNING --> FOLLOW_UP_REVIEW: every finding disputed
    IMPLEMENTING --> VALIDATING
    IMPLEMENTING --> PLANNING: plan infeasible
    VALIDATING --> FOLLOW_UP_REVIEW
    FOLLOW_UP_REVIEW --> PLANNING: changes required
    FOLLOW_UP_REVIEW --> FINAL_VERIFICATION: ready
    FINAL_VERIFICATION --> PLANNING: new defect
    FINAL_VERIFICATION --> READY_TO_MERGE: gate passed
    FINAL_VERIFICATION --> STALE: branches moved
    READY_TO_MERGE --> STALE: branches moved
    READY_TO_MERGE --> COMPLETED: applied or accepted
    COMPLETED --> [*]
```

The waiting states reachable from every work state are left out of the diagram. They are in the table below.

## 2. Transitions

Any pair not listed is illegal: `transition()` returns `ILLEGAL_TRANSITION` and nothing is written. Every transition writes the job row (with `version` incremented), one event and any outbox rows in one transaction.

| ID | From → To | Event | Precondition | Effects after commit |
|---|---|---|---|---|
| T01 | `QUEUED` → `INITIALIZING` | `JOB_CLAIMED` | Free concurrency slot; leases acquired | Resolve refs, pin commits |
| T02 | `INITIALIZING` → `AUTHENTICATING` | `JOB_INITIALIZED` | Pins and config hash stored; disclosure accepted for this repository | Probe both providers |
| T03 | `AUTHENTICATING` → `PREPARING_WORKTREE` | `AUTH_VERIFIED` | Auth modes match; models and efforts available | Create branch and worktree |
| T04 | `PREPARING_WORKTREE` → `BASELINE_VALIDATION` | `WORKTREE_READY` | Worktree HEAD equals pinned source and is clean | Run setup, then checks |
| T05 | `BASELINE_VALIDATION` → `INITIAL_REVIEW` | `BASELINE_RECORDED` | Setup passed; each required check has a result | Start Sol review |
| T06 | `INITIAL_REVIEW` → `PLANNING` | `REVIEW_ACCEPTED` | Verdict requires changes; iteration budget remains | Open iteration 1; start planner |
| T07 | `INITIAL_REVIEW` → `FINAL_VERIFICATION` | `REVIEW_ACCEPTED` | Verdict ready after engine checks | Evaluate gate |
| T08 | `PLANNING` → `IMPLEMENTING` | `PLAN_ACCEPTED` | At least one target | Start implementer |
| T09 | `PLANNING` → `FOLLOW_UP_REVIEW` | `PLAN_ACCEPTED` | No targets; every finding has a disposition | Start Terra with the dispute rationale |
| T10 | `IMPLEMENTING` → `VALIDATING` | `CHANGES_CAPTURED` | Diff inspected; within scope; checkpoint committed or diff empty | Run checks on the checkpoint |
| T11 | `VALIDATING` → `FOLLOW_UP_REVIEW` | `CHECKS_RECORDED` | Each required check has a result for this tree | Start Terra |
| T12 | `FOLLOW_UP_REVIEW` → `PLANNING` | `REVIEW_ACCEPTED` | Changes required; budget remains; no convergence stop | Open next iteration; start planner |
| T13 | `FOLLOW_UP_REVIEW` → `FINAL_VERIFICATION` | `REVIEW_ACCEPTED` | Verdict ready after engine checks | Evaluate gate |
| T14 | `FINAL_VERIFICATION` → `PLANNING` | `FINAL_REVIEW_ACCEPTED` | Independent review requires changes; budget remains | Open next iteration; start planner |
| T15 | `FINAL_VERIFICATION` → `READY_TO_MERGE` | `GATE_PASSED` | Every gate rule in section 5 holds | Notify |
| T16 | `FINAL_VERIFICATION` → `STALE` | `REFS_MOVED` | Source or base differs from its pin | Notify |
| T17 | `READY_TO_MERGE` → `COMPLETED` | `RESULT_APPLIED`, `RESULT_ACCEPTED` | Apply verified, or the user accepts without applying | |
| T18 | `READY_TO_MERGE` → `STALE` | `REFS_MOVED` | As T16 | Notify |
| T19 | any work state → `AWAITING_HUMAN_INPUT` | `QUESTION_RAISED` | Question rows stored in the same transaction | Notify |
| T20 | `AWAITING_HUMAN_INPUT` → `resume_state` | `QUESTIONS_ANSWERED` | No blocking question is open | New attempt with the answers |
| T21 | any work state → `AWAITING_APPROVAL` | `APPROVAL_REQUIRED` | Approval row stored in the same transaction | Notify |
| T22 | `AWAITING_APPROVAL` → `resume_state` | `APPROVAL_GRANTED` | Subject hash is unchanged | Continue the stage |
| T23 | `AWAITING_APPROVAL` → `BLOCKED` | `APPROVAL_DENIED` | | Notify with remedies |
| T24 | `QUEUED`, `RATE_LIMITED`, any work state → `PAUSED` | `PAUSE_REQUESTED` | | Stop at a safe boundary. From `RATE_LIMITED`, keep its `resume_state` and drop the retry timer |
| T25 | `PAUSED` → `resume_state` | `RESUME_REQUESTED` | Reconciliation clean; `QUEUED` resumes to `QUEUED` | New attempt |
| T26 | any work state → `RATE_LIMITED` | `RATE_LIMIT_HIT` | Provider reports a limit | Notify; schedule a retry if the reset time is known |
| T27 | `RATE_LIMITED` → `resume_state` | `RESUME_REQUESTED`, `RESET_REACHED` | | New attempt |
| T28 | any work state → `BLOCKED` | `STOP_RULE_HIT` | A reason code from the table below | Notify with remedies |
| T29 | `BLOCKED` → `resume_state` | `REMEDY_APPLIED` | The remedy addresses the stored reason | New attempt |
| T30 | `STALE` → `resume_state` | `REFS_RESTORED` | Refs equal their pins again | Re-evaluate gate |
| T31 | any non-terminal state → `FAILED` | `UNRECOVERABLE_ERROR` | Reconciliation or invariants failed | Keep worktree; notify |
| T32 | any non-terminal state → `CANCELLED` | `CANCEL_REQUESTED` | | Stop children; keep worktree |
| T33 | `IMPLEMENTING` → `PLANNING` | `PLAN_INFEASIBLE` | First time in this iteration | New planner attempt with the implementer's reasons |

For `STALE` jobs the usual path is `reviewloop start --supersedes <job>`: a new job against the new commits, with the old one moved to `CANCELLED` and linked. There is no automatic rebase.

New commits on the source branch **during** a job are normal, because the developer keeps working. They add a warning event. The final gate then reports `STALE`. A finished job is compared with its branches every minute while an engine runs: it turns `STALE`, valid again when they move back, or `COMPLETED` when the source branch now is the result; the user can still export the patch.

### Block reasons

| Code | Remedy |
|---|---|
| `MAX_ITERATIONS`, `REPEATED_FINDING`, `FINAL_REVIEW_LIMIT`, `JOB_TIME_LIMIT` | Raise that limit for this job, or cancel |
| `OSCILLATION`, `BROAD_EDIT` | Give guidance and retry, or cancel |
| `AUTH_MODE_MISMATCH`, `NOT_AUTHENTICATED`, `AUTH_AMBIGUOUS` | Fix the login outside ReviewLoop, then resume |
| `PAID_OVERAGE_DETECTED` | Allow overage for this job explicitly, or wait |
| `MODEL_UNAVAILABLE`, `EFFORT_UNSUPPORTED`, `MODEL_SUBSTITUTED` | Retry with the same model, or start a new job with another one. A job keeps its configuration, because every result is tied to it |
| `CAPABILITY_MISSING`, `SANDBOX_UNAVAILABLE` | Install the missing piece, then resume |
| `INVALID_AGENT_OUTPUT`, `PROVIDER_REFUSED`, `PROVIDER_ERROR` | Retry, or cancel |
| `SETUP_FAILED`, `CHECKS_NOT_CONFIGURED`, `CHECK_INFRASTRUCTURE` | Fix the cause outside ReviewLoop, then resume |
| `POLICY_VIOLATION`, `APPROVAL_DENIED` | Inspect, then retry or cancel |
| `AMBIGUOUS_STATE` | Discard the partial work, of which a copy is kept, or cancel, which leaves the worktree as it is |

A job's configuration is frozen, so changed configuration needs a new job. A remedy is accepted only if it fits the stored reason, and a raised limit must be higher than before.

## 3. Pause, cancel and crash behavior

"Safe boundary" means the current read-only call is aborted and discarded, or the current write stage finishes stopping and its partial diff is saved as an artifact.

| State | Pause | Cancel | After a crash |
|---|---|---|---|
| `QUEUED` | Immediate | Immediate | Unchanged |
| `INITIALIZING` | After ref resolution | Immediate | Redo; no external effect |
| `AUTHENTICATING` | Abort probe | Abort probe | Redo |
| `PREPARING_WORKTREE` | After the Git command | After the Git command | Adopt the worktree if its identity matches, else see C2 |
| `BASELINE_VALIDATION` | Kill the process group | Kill the process group | Rerun setup and checks |
| `INITIAL_REVIEW` | Abort; discard | Abort; discard | New attempt; read-only |
| `PLANNING` | Abort; discard | Abort; discard | New attempt; read-only |
| `IMPLEMENTING` | Abort; save partial diff | Abort; save partial diff | C4 to C6 |
| `VALIDATING` | Kill the process group | Kill the process group | Verify the tree, rerun checks |
| `FOLLOW_UP_REVIEW` | Abort; discard | Abort; discard | New attempt; read-only |
| `FINAL_VERIFICATION` | Abort; discard | Abort; discard | Re-evaluate the gate |
| `AWAITING_HUMAN_INPUT` | Not needed, already waiting | Immediate | Unchanged; outbox resends if undelivered |
| `AWAITING_APPROVAL` | Not needed, already waiting | Immediate | Unchanged; outbox resends if undelivered |
| `PAUSED` | No change | Immediate | Unchanged |
| `RATE_LIMITED` | Moves to `PAUSED`, retry dropped | Immediate | Retry timer rebuilt from the stored reset time |
| `STALE` | Not needed, already waiting | Immediate | Refs checked again |
| `BLOCKED` | Not needed, already waiting | Immediate | Unchanged |
| `READY_TO_MERGE` | Not needed, already waiting | Immediate | Refs checked again |
| `COMPLETED` | Rejected | Rejected | Unchanged |
| `FAILED` | Rejected | Rejected | Unchanged |
| `CANCELLED` | Rejected | Rejected | Leftover child processes are stopped |

If a provider process ignores the abort, it is killed. The provider may still finish and bill the server-side request, and the event log says so.

## 4. Stage algorithms

### Every agent stage

1. **Prepare.** In one transaction insert a `stage_attempts` row (`PREPARED`) with input tree, config hash, prompt version, requested model and effort. `(job_id, stage, ordinal)` identifies the attempt and is unique.
2. **Guard.** Repeat the auth check. An unrecognized or conflicting login mode is `AUTH_AMBIGUOUS`. Confirm the worktree tree equals the input tree.
3. **Launch.** Start the child through our launcher, which waits. Store pid and process start time (`RUNNING`), then release it. The launcher exits if the engine dies before releasing it, so no unrecorded process can do work. The session ID is stored when the provider reports it.
4. **Stream.** Normalize provider events, redact, store in order.
5. **Validate.** Parse against the schema, then apply the semantic rules in section 8. On failure, resume the same session with the errors, or ask again from the start if the provider cannot resume. After two corrections, `INVALID_AGENT_OUTPUT`.
6. **Verify.** Check the serving model where reported. HEAD of the worktree must not have moved, and in a read-only stage no file may have changed; otherwise `POLICY_VIOLATION`. Other refs are not compared, because the user may commit to their own branches meanwhile.
7. **Commit result.** Store the report, mark the attempt `SUCCEEDED` and apply the transition in one transaction.

Attempt statuses: `PREPARED` `RUNNING` `SUCCEEDED` `FAILED` `CANCELLED` `INTERRUPTED`.

```mermaid
sequenceDiagram
    participant E as Engine
    participant D as SQLite
    participant P as Provider
    participant G as Git manager
    participant V as Check runner
    E->>D: attempt PREPARED (planner)
    E->>P: Opus: findings, history, decisions
    P-->>E: plan
    E->>D: plan stored, IMPLEMENTING
    E->>P: Sonnet: scoped plan
    P-->>E: report
    E->>G: inspect actual diff
    G-->>E: changed paths, tree
    E->>G: checkpoint commit with attempt trailer
    E->>D: checkpoint PENDING, VALIDATING
    E->>V: run checks on that commit
    V-->>E: results
    E->>D: checkpoint PASSED or FAILED, FOLLOW_UP_REVIEW
    E->>P: Terra: full diff, last diff, findings, results
    P-->>E: verdict
    E->>D: findings updated, next state
```

### Stage rules

**Baseline.** Setup runs first; if it fails, `SETUP_FAILED`. Checks then run on the unmodified source commit, and failures here are recorded as pre-existing. If the sandbox cannot start, `SANDBOX_UNAVAILABLE`. If a check cannot start at all (missing program, for example), `CHECK_INFRASTRUCTURE`, which is never treated as a test failure.

**Reviews.** A review that required changes but hit a limit is used again after the limit was raised; it is not paid for twice. Input is the diff from the merge base to the current tree, plus context the agent reads itself. The follow-up review also receives the last iteration's diff, all open findings with our IDs, plans, reports, decisions and check results. It uses its own prompt.

**Planning.** Each open finding gets one disposition: `VALID`, `FALSE_POSITIVE`, `DUPLICATE`, `INTENTIONAL`, `NON_BLOCKING` or `NEEDS_CLARIFICATION`. A planner cannot close a blocking finding. A disputed one goes to the next review with the rationale:

- The reviewer agrees: the finding becomes `REJECTED`.
- The reviewer maintains it once: it returns to the planner with the reviewer's evidence.
- The reviewer maintains it twice: the user decides (T19).

**Implementation.** The engine compares the real Git diff with the plan's allowed paths. New test files matching the profile's test globs are allowed. Any other path outside the plan leads to `AWAITING_APPROVAL`. More than `maxChangedFiles` (40) or `maxChangedLines` (1500) stops with `BROAD_EDIT`.

**Validation.** Checks run against the checkpoint commit. If a check modifies tracked files, the diff is saved, the *review* worktree is reset to the checkpoint and the check is reported as mutating. A failure absent from the baseline becomes a blocking finding of category `VALIDATION`, whatever the reviewer says.

**Final verification.** Run the gate. If policy asks for an independent review of this tree and none exists, run Sol. The row of a review that passed, keyed by tree, is what stops it from repeating. Policy `risk-based` triggers when any of these hold: at least 2 iterations; more than 400 changed lines or 15 files; a finding of severity `HIGH` or above; a changed path matching `riskPaths`. At most `maxFinalReviews` (2) per job.

### Run counts

With N iterations and no retries: 1 initial review + 3N agent runs + final reviews. An iteration where every finding is disputed uses 2 runs, not 3.

## 5. Readiness gate

`evaluateGate()` is a pure function. All rules must hold for the **same** tree and config hash:

| Rule | Fails to |
|---|---|
| G1: worktree is clean and HEAD's tree is the reviewed tree | `BLOCKED` (`AMBIGUOUS_STATE`) |
| G2: the latest accepted review for this tree says ready | `PLANNING` |
| G3: no blocking finding is unresolved | `PLANNING` |
| G4: no blocking question is open | `AWAITING_HUMAN_INPUT` |
| G5: every required check passed on this tree, or has a waiver | `AWAITING_APPROVAL` for a waiver |
| G6: at least one required check is configured, or the user accepted "no checks" for this repository | `BLOCKED` (`CHECKS_NOT_CONFIGURED`) |
| G7: independent review done for this tree, if policy requires it | Run it |
| G8: source and base refs equal their pins | `STALE` |

Waivers name one check, one job and one failure signature, with a reason. They can cover only failures present in the baseline, unless user config sets `allowWaivingNewFailures`.

## 6. Persistence and recovery

- **Transactions.** State, event and outbox change together. Updates use `WHERE id = ? AND version = ?`; zero rows changed means another writer won, and the caller reloads.
- **Events.** `events.seq` is a global increasing integer. `job_seq` is gapless per job.
- **Leases.** One lease per repository and one per worktree, 60 seconds, renewed every 20. They are held only while the engine works on the job, so a job that waits for an answer blocks nobody. The lease `epoch` increases on each acquisition, and writes carry it, so a stale holder cannot commit.
- **Idempotency.** Mutating API calls accept `Idempotency-Key`. Same key and body replays the stored response; same key and different body is a conflict. Kept 24 hours.
- **Retries.** Only errors classed `TRANSIENT` retry automatically: 3 tries, exponential backoff from 2 to 60 seconds with jitter. Each is a new attempt.

### Crash points

On startup the engine takes the instance lock and frees the leases of the engine before it, then reconciles every non-terminal job before scheduling anything.

| # | Crash happens | Found by | Recovery |
|---|---|---|---|
| C1 | After state commit, before the effect is released | Attempt `PREPARED`, no pid | Launch it. A launcher that was started but never released has already exited |
| C2 | While creating the worktree | `git worktree list` against the stored path and branch | Adopt on exact match. Remove only if it is ours, clean and without commits. Else `AMBIGUOUS_STATE` |
| C3 | During a read-only agent run | Attempt `RUNNING`; pid dead, or alive with a matching start time | Stop a survivor, mark `INTERRUPTED`, new attempt |
| C4 | During implementation, files changed | Worktree dirty, HEAD equals the last checkpoint | Save the partial diff as an artifact, reset the review worktree to the checkpoint, new attempt |
| C5 | After the checkpoint commit, before its hash is stored | HEAD is one commit ahead with this attempt's trailer | Adopt the commit after repeating the scope check; do not run the agent again |
| C6 | HEAD or branch is something we did not create | No matching trailer | `AMBIGUOUS_STATE`; change nothing |
| C7 | During checks | Validation run `RUNNING` | Stop survivors, verify the tree, run again |
| C8 | After results are stored, before the transition | Cannot happen: same transaction | None |
| C9 | After a notification is shown, before it is marked | Outbox row `SENDING` | Send again; same dedupe key, so clients collapse it |
| C10 | During apply | `apply_operations` row `STARTED` | Compare the target ref with expected before and after values: finished, not started, or `AMBIGUOUS_STATE` |

## 7. Database

The schema below is migration `0001`; a test keeps the two identical. Times are Unix milliseconds. IDs are ULIDs with a type prefix.

```sql
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL
) STRICT;
CREATE TABLE settings (
  key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE repositories (
  id TEXT PRIMARY KEY,
  root_path TEXT NOT NULL UNIQUE,
  git_common_dir TEXT NOT NULL,
  disclosure_accepted_at INTEGER,
  no_checks_accepted_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE artifacts (
  sha256 TEXT PRIMARY KEY, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
  truncated INTEGER NOT NULL, redacted INTEGER NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE prompt_versions (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, content_sha256 TEXT NOT NULL,
  content TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (name, content_sha256)
) STRICT;
CREATE TABLE job_configs (
  hash TEXT PRIMARY KEY, profile TEXT NOT NULL, config_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  config_hash TEXT NOT NULL REFERENCES job_configs(hash),
  state TEXT NOT NULL CHECK (state IN (
    'QUEUED','INITIALIZING','AUTHENTICATING','PREPARING_WORKTREE','BASELINE_VALIDATION',
    'INITIAL_REVIEW','PLANNING','IMPLEMENTING','VALIDATING','FOLLOW_UP_REVIEW',
    'FINAL_VERIFICATION','READY_TO_MERGE','COMPLETED','AWAITING_HUMAN_INPUT',
    'AWAITING_APPROVAL','PAUSED','RATE_LIMITED','STALE','BLOCKED','FAILED','CANCELLED')),
  resume_state TEXT,
  resume_attempt_id TEXT REFERENCES stage_attempts(id),
  reason_code TEXT,
  reason_detail TEXT,
  retry_at INTEGER,
  source_ref TEXT NOT NULL, base_ref TEXT NOT NULL,
  source_commit TEXT, base_commit TEXT, merge_base TEXT,
  branch TEXT UNIQUE, worktree_path TEXT UNIQUE,
  iteration INTEGER NOT NULL DEFAULT 0,
  final_review_count INTEGER NOT NULL DEFAULT 0,
  limits_json TEXT NOT NULL,
  supersedes_job_id TEXT REFERENCES jobs(id),
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER,
  CHECK (state NOT IN ('AWAITING_HUMAN_INPUT','AWAITING_APPROVAL','PAUSED','RATE_LIMITED','STALE','BLOCKED')
         OR resume_state IS NOT NULL)
) STRICT;
CREATE INDEX jobs_by_state ON jobs(state, created_at);
CREATE INDEX jobs_by_repository ON jobs(repository_id, created_at);
CREATE TABLE leases (
  resource TEXT PRIMARY KEY, holder TEXT NOT NULL, job_id TEXT REFERENCES jobs(id),
  epoch INTEGER NOT NULL, expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE iterations (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), number INTEGER NOT NULL,
  start_tree TEXT NOT NULL, end_tree TEXT, started_at INTEGER NOT NULL, finished_at INTEGER,
  UNIQUE (job_id, number)
) STRICT;
CREATE TABLE stage_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  iteration_id TEXT REFERENCES iterations(id),
  stage TEXT NOT NULL, ordinal INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PREPARED','RUNNING','SUCCEEDED','FAILED','CANCELLED','INTERRUPTED')),
  input_tree TEXT, input_sha256 TEXT REFERENCES artifacts(sha256),
  config_hash TEXT NOT NULL REFERENCES job_configs(hash),
  prompt_version_id TEXT REFERENCES prompt_versions(id),
  provider TEXT, requested_model TEXT, served_model TEXT, effort TEXT, auth_mode TEXT,
  pid INTEGER, process_started_at TEXT,
  error_code TEXT, error_detail TEXT,
  transcript_sha256 TEXT REFERENCES artifacts(sha256),
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
  UNIQUE (job_id, stage, ordinal)
) STRICT;
CREATE UNIQUE INDEX one_active_attempt ON stage_attempts(job_id) WHERE status IN ('PREPARED','RUNNING');
CREATE TABLE provider_sessions (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES stage_attempts(id),
  provider TEXT NOT NULL, external_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (provider, external_id, attempt_id)
) STRICT;
CREATE TABLE usage_records (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES stage_attempts(id),
  model TEXT NOT NULL, input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER,
  provider_cost_estimate_usd REAL, raw_json TEXT NOT NULL
) STRICT;
CREATE TABLE reviews (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL UNIQUE REFERENCES stage_attempts(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL CHECK (kind IN ('INITIAL','FOLLOW_UP','FINAL')),
  tree TEXT NOT NULL, config_hash TEXT NOT NULL REFERENCES job_configs(hash),
  reported_verdict TEXT NOT NULL, effective_verdict TEXT NOT NULL,
  report_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
-- Content that passed needs no second look. Any other verdict may be repeated on the same content,
-- for example when the user or a reviewer then rejected the findings.
CREATE UNIQUE INDEX one_final_review_per_tree ON reviews(job_id, tree, config_hash)
  WHERE kind = 'FINAL' AND effective_verdict = 'READY_TO_MERGE';
CREATE TABLE findings (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), number INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'OPEN','VALIDATED','IN_PROGRESS','RESOLVED','VERIFIED','REJECTED','DEFERRED','REOPENED','NEEDS_INPUT')),
  severity TEXT NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM','LOW','INFO')),
  category TEXT NOT NULL, blocking INTEGER NOT NULL,
  file TEXT, symbol TEXT, start_line INTEGER, end_line INTEGER,
  title TEXT NOT NULL, body_json TEXT NOT NULL, fingerprint TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0, dispute_count INTEGER NOT NULL DEFAULT 0,
  first_review_id TEXT REFERENCES reviews(id),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE (job_id, number)
) STRICT;
CREATE INDEX findings_by_fingerprint ON findings(job_id, fingerprint);
CREATE TABLE finding_history (
  id TEXT PRIMARY KEY, finding_id TEXT NOT NULL REFERENCES findings(id),
  attempt_id TEXT REFERENCES stage_attempts(id), actor TEXT NOT NULL,
  from_status TEXT, to_status TEXT NOT NULL, disposition TEXT, rationale TEXT,
  evidence_json TEXT, checkpoint_id TEXT REFERENCES checkpoints(id), created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX finding_history_by_finding ON finding_history(finding_id, created_at);
CREATE TABLE finding_links (
  finding_id TEXT NOT NULL REFERENCES findings(id), other_id TEXT NOT NULL REFERENCES findings(id),
  relation TEXT NOT NULL CHECK (relation IN ('POSSIBLE_DUPLICATE','DUPLICATE')), score REAL,
  PRIMARY KEY (finding_id, other_id), CHECK (finding_id <> other_id)
) STRICT;
CREATE TABLE remediation_plans (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL UNIQUE REFERENCES stage_attempts(id),
  iteration_id TEXT NOT NULL REFERENCES iterations(id), plan_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE implementation_reports (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL UNIQUE REFERENCES stage_attempts(id),
  plan_id TEXT NOT NULL REFERENCES remediation_plans(id),
  report_json TEXT NOT NULL, actual_paths_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  attempt_id TEXT NOT NULL UNIQUE REFERENCES stage_attempts(id),
  commit_sha TEXT NOT NULL, parent_sha TEXT NOT NULL, tree TEXT NOT NULL,
  validation TEXT NOT NULL DEFAULT 'PENDING' CHECK (validation IN ('PENDING','PASSED','FAILED')),
  created_at INTEGER NOT NULL, UNIQUE (job_id, commit_sha)
) STRICT;
CREATE INDEX checkpoints_by_tree ON checkpoints(job_id, tree);
CREATE TABLE validation_runs (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES stage_attempts(id),
  kind TEXT NOT NULL CHECK (kind IN ('SETUP','BASELINE','ITERATION')),
  tree TEXT NOT NULL, config_hash TEXT NOT NULL REFERENCES job_configs(hash), sandbox TEXT NOT NULL,
  started_at INTEGER NOT NULL, finished_at INTEGER
) STRICT;
CREATE TABLE check_results (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES validation_runs(id),
  check_name TEXT NOT NULL, required INTEGER NOT NULL, argv_json TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('PASSED','FAILED','TIMED_OUT','ERROR','SKIPPED')),
  exit_code INTEGER, duration_ms INTEGER NOT NULL, failure_signature TEXT,
  pre_existing INTEGER NOT NULL DEFAULT 0, mutated_files INTEGER NOT NULL DEFAULT 0,
  log_sha256 TEXT REFERENCES artifacts(sha256), UNIQUE (run_id, check_name)
) STRICT;
CREATE TABLE waivers (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), check_name TEXT NOT NULL,
  failure_signature TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (job_id, check_name, failure_signature)
) STRICT;
CREATE TABLE questions (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  attempt_id TEXT REFERENCES stage_attempts(id), finding_id TEXT REFERENCES findings(id),
  topic_key TEXT NOT NULL, blocking INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','ANSWERED','WITHDRAWN')),
  question_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX one_open_question_per_topic ON questions(job_id, topic_key) WHERE status = 'OPEN';
CREATE TABLE answers (
  id TEXT PRIMARY KEY, question_id TEXT NOT NULL UNIQUE REFERENCES questions(id),
  choice_id TEXT, text TEXT, actor TEXT NOT NULL, client TEXT NOT NULL, created_at INTEGER NOT NULL,
  CHECK (choice_id IS NOT NULL OR text IS NOT NULL)
) STRICT;
CREATE TABLE approvals (
  id TEXT PRIMARY KEY, job_id TEXT REFERENCES jobs(id), repository_id TEXT NOT NULL REFERENCES repositories(id),
  kind TEXT NOT NULL CHECK (kind IN ('COMMAND','SCOPE','WAIVER','NETWORK','WEAKER_SANDBOX','PAID_OVERAGE')),
  subject_hash TEXT NOT NULL, subject_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','GRANTED','DENIED','REVOKED')),
  actor TEXT, created_at INTEGER NOT NULL, decided_at INTEGER
) STRICT;
CREATE INDEX approvals_lookup ON approvals(repository_id, kind, subject_hash, status);
CREATE TABLE apply_operations (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), mode TEXT NOT NULL,
  target_ref TEXT NOT NULL, expected_before TEXT NOT NULL, expected_after TEXT,
  status TEXT NOT NULL CHECK (status IN ('STARTED','SUCCEEDED','CONFLICT','FAILED')),
  created_at INTEGER NOT NULL, finished_at INTEGER
) STRICT;
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES jobs(id),
  job_seq INTEGER NOT NULL, type TEXT NOT NULL, schema_version TEXT NOT NULL,
  attempt_id TEXT REFERENCES stage_attempts(id), payload_json TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (job_id, job_seq)
) STRICT;
CREATE TABLE outbox (
  id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, job_id TEXT NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL, payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','SENDING','SENT','FAILED')),
  tries INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER NOT NULL, sent_at INTEGER
) STRICT;
CREATE INDEX outbox_due ON outbox(status, next_try_at);
CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, response_json TEXT, status_code INTEGER, expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL,
  subject TEXT NOT NULL, detail_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
```

```mermaid
erDiagram
    repositories ||--o{ jobs : has
    job_configs ||--o{ jobs : freezes
    jobs ||--o{ iterations : has
    jobs ||--o{ stage_attempts : runs
    iterations ||--o{ stage_attempts : groups
    prompt_versions ||--o{ stage_attempts : used_by
    stage_attempts ||--o{ provider_sessions : opens
    stage_attempts ||--o{ usage_records : reports
    stage_attempts ||--o| reviews : yields
    stage_attempts ||--o| remediation_plans : yields
    stage_attempts ||--o| implementation_reports : yields
    stage_attempts ||--o| checkpoints : commits
    stage_attempts ||--o{ validation_runs : runs
    validation_runs ||--o{ check_results : has
    jobs ||--o{ findings : tracks
    findings ||--o{ finding_history : logs
    findings ||--o{ finding_links : relates
    jobs ||--o{ questions : raises
    questions ||--o| answers : gets
    jobs ||--o{ approvals : needs
    jobs ||--o{ waivers : has
    jobs ||--o{ events : emits
    jobs ||--o{ outbox : notifies
    jobs ||--o{ apply_operations : applies
```

**Migrations.** Numbered SQL files, forward only, each in a transaction, with stored checksums. An existing database is copied to `backups/` before migrating. A changed checksum or a newer schema refuses to start.

**Retention.** `reviewloop cleanup` lists what it would remove and needs confirmation. Defaults: artifacts of finished jobs 30 days, events 180 days, audit log kept. The newest event of each job always stays, because `job_seq` continues from it. Worktrees are never removed automatically.

## 8. Contracts

All contracts live in `packages/contracts`, carry `schemaVersion`, and reject unknown fields on input. Minor versions add optional fields; a major version needs a new schema and a stored-data reader. Provider JSON Schemas are generated from these with `z.toJSONSchema()`. Whatever a provider's schema support lacks (R7) is still enforced locally.

```ts
import { z } from 'zod';

const version = z.literal('1.0');
export const Severity = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);
export const Category = z.enum([
  'CORRECTNESS', 'SECURITY', 'DATA_INTEGRITY', 'CONCURRENCY', 'PERFORMANCE', 'RESOURCE_LIFETIME',
  'API_COMPATIBILITY', 'ARCHITECTURE', 'ERROR_HANDLING', 'TESTING', 'VALIDATION', 'OTHER',
]);
export const Verdict = z.enum(['READY_TO_MERGE', 'CHANGES_REQUIRED', 'NEEDS_INPUT', 'BLOCKED']);
export const Disposition = z.enum([
  'VALID', 'FALSE_POSITIVE', 'DUPLICATE', 'INTENTIONAL', 'NON_BLOCKING', 'NEEDS_CLARIFICATION',
]);

export const AgentQuestion = z.strictObject({
  topicKey: z.string().regex(/^[a-z0-9-]{3,64}$/),
  findingId: z.string().nullable(),
  question: z.string().min(1).max(2000),
  context: z.string().max(4000),
  whyItMatters: z.string().max(2000),
  paths: z.array(z.string()).max(20),
  choices: z.array(z.strictObject({
    id: z.string(), label: z.string().max(200), consequence: z.string().max(1000),
  })).max(6),
  recommendedChoiceId: z.string().nullable(),
  blocking: z.boolean(),
});

export const ReportedFinding = z.strictObject({
  reporterId: z.string().max(40),
  existingFindingId: z.string().nullable(),
  severity: Severity,
  category: Category,
  file: z.string().nullable(),
  symbol: z.string().nullable(),
  startLine: z.number().int().positive().nullable(),
  endLine: z.number().int().positive().nullable(),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(4000),
  evidence: z.string().min(1).max(4000),
  recommendation: z.string().max(4000),
  blocking: z.boolean(),
  confidence: z.number().min(0).max(1).nullable(),
});

export const ReviewResult = z.strictObject({
  schemaVersion: version,
  verdict: Verdict,
  reviewedCommit: z.string(),
  reviewedContentHash: z.string(),
  summary: z.string().max(4000),
  findings: z.array(ReportedFinding).max(100),
  previousFindings: z.array(z.strictObject({
    findingId: z.string(),
    assessment: z.enum(['FIXED', 'STILL_PRESENT', 'DISPUTE_ACCEPTED', 'DISPUTE_REJECTED', 'NOT_ASSESSED']),
    evidence: z.string().max(4000),
  })),
  questions: z.array(AgentQuestion).max(10),
});

export const RemediationPlan = z.strictObject({
  schemaVersion: version,
  dispositions: z.array(z.strictObject({
    findingId: z.string(), disposition: Disposition, rationale: z.string().min(1).max(4000),
    duplicateOf: z.string().nullable(),
  })),
  targets: z.array(z.strictObject({
    findingIds: z.array(z.string()).min(1),
    rootCause: z.string().max(4000),
    changes: z.array(z.strictObject({ path: z.string(), intent: z.string().max(2000) })).min(1),
    order: z.number().int().nonnegative(),
    constraints: z.array(z.string()),
    regressionRisk: z.string().max(2000),
    tests: z.array(z.string()),
    acceptance: z.array(z.string()).min(1),
  })),
  questions: z.array(AgentQuestion).max(10),
});

export const ImplementationReport = z.strictObject({
  schemaVersion: version,
  outcome: z.enum(['DONE', 'PARTIAL', 'INFEASIBLE']),
  addressed: z.array(z.strictObject({ findingId: z.string(), summary: z.string().max(2000) })),
  changedFiles: z.array(z.string()),
  testsAdded: z.array(z.string()),
  deviations: z.array(z.string()),
  remaining: z.array(z.string()),
  questions: z.array(AgentQuestion).max(10),
});

export const ApiError = z.strictObject({
  schemaVersion: version,
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
  requestId: z.string(),
});

export const EventEnvelope = z.strictObject({
  schemaVersion: version,
  seq: z.number().int().positive(),
  jobId: z.string(),
  jobSeq: z.number().int().positive(),
  type: z.string(),
  attemptId: z.string().nullable(),
  at: z.number().int(),
  payload: z.record(z.string(), z.unknown()),
});
```

The answer, waiver, check-result and job-summary contracts mirror their tables in section 7.

### Semantic rules

A report that parses can still be rejected:

| Rule | Result |
|---|---|
| `reviewedContentHash` is not the tree we sent | Repair, then reject |
| `READY_TO_MERGE` with a blocking finding, a blocking question, or an open blocking finding not assessed `FIXED` or `DISPUTE_ACCEPTED` | Effective verdict is `CHANGES_REQUIRED` or `NEEDS_INPUT` |
| `READY_TO_MERGE` while a required check newly fails | Effective verdict is `CHANGES_REQUIRED` |
| `CHANGES_REQUIRED` with no actionable finding | Repair, then reject |
| `NEEDS_INPUT` with no question | Repair, then reject |
| `BLOCKED` | Becomes a question to the user with the reviewer's reason |
| A path is absolute, escapes the repository, or does not exist where it must | Repair, then reject |
| A plan omits an open finding, or refers to an unknown ID | Repair, then reject |
| `INFEASIBLE` from the implementer | Back to the planner once in the same iteration, then the user |

Both the reported and the effective verdict are stored. Confidence is shown as advisory and never used in a decision.

## 9. Findings

| Status | Meaning | Next |
|---|---|---|
| `OPEN` | Reported | `VALIDATED`, `RESOLVED`, `REJECTED`, `DEFERRED`, `NEEDS_INPUT` |
| `VALIDATED` | Planner agrees | `IN_PROGRESS`, `RESOLVED`, `REJECTED`, `NEEDS_INPUT` |
| `IN_PROGRESS` | In the current plan | `RESOLVED`, `VALIDATED` |
| `RESOLVED` | A checkpoint claims a fix | `VERIFIED`, `REOPENED` |
| `VERIFIED` | A reviewer confirmed the fix | `REOPENED` |
| `REJECTED` | Reviewer or user agreed it is not a defect | `REOPENED` |
| `DEFERRED` | Non-blocking, reported only | `REOPENED` |
| `REOPENED` | A fix failed, or new evidence | `VALIDATED`, `RESOLVED`, `REJECTED`, `DEFERRED`, `NEEDS_INPUT` |
| `NEEDS_INPUT` | Waiting for the user | `VALIDATED`, `RESOLVED`, `REJECTED`, `DEFERRED` |

"Unresolved" in gate rule G3 means any status except `VERIFIED`, `REJECTED` and `DEFERRED`. A blocking finding can become `DEFERRED` only by a recorded user decision.

- From `VERIFIED`, `REJECTED` or `DEFERRED`, `REOPENED` requires evidence text that differs from what is stored. From `RESOLVED`, "still present" is enough.
- A finding the **user** rejected or deferred stays closed for the job. A reviewer's repeated report is only noted.
- One change can fix several findings, so any open finding can go through `RESOLVED` to `VERIFIED` when the reviewed content is newer than the last review.
- A repeated report can raise severity and blocking, never lower them.
- A failed required check becomes a finding identified by check name and failure signature. Only the engine closes it, when that failure is gone.
- Agents and people refer to findings by number within the job: `F1`, `F2`.

**Fingerprint:** SHA-256 of category, repository-relative path, symbol (or, without one, a hash of the cited lines with whitespace removed), and the sorted significant words of the title. Line numbers are left out because they move.

**Similarity score:** 0.35 same file (following Git renames) + 0.25 same symbol or overlapping lines after mapping through the diff + 0.15 same category + 0.25 token-set similarity of title and evidence. Thresholds and matching order are in [ADR 0010](decisions/0010-finding-identity.md).

**Severity policy:** findings at `MEDIUM` or above, and every blocking finding, go to the planner. `LOW` and `INFO` that are not blocking become `DEFERRED`.

## 10. Convergence

Evaluated after each accepted review and each checkpoint:

| Signal | Rule | Result |
|---|---|---|
| Iterations | `iteration = maxIterations` (5) and changes are still required | `MAX_ITERATIONS` |
| Repeated finding | A blocking finding has had `maxRepeatedFindingAttempts` (2) fix attempts and is still present | `REPEATED_FINDING` |
| Oscillation | The tree of a fix, before it is committed, equals any earlier tree of this job except its parent | `OSCILLATION` |
| No change | The diff is empty | Counts as an attempt on each target, so the repeat rule stops it |
| Disputes | A finding is maintained twice against the planner | Question to the user |
| Broad edit | Over the size limits | `BROAD_EDIT` |
| Final reviews | Over `maxFinalReviews` (2) | `FINAL_REVIEW_LIMIT` |
| Time | Active time over `jobActiveTimeLimit` (4 h); waiting time and interrupted attempts excluded | `JOB_TIME_LIMIT` |

None of these can produce readiness.

## 11. Provider port

```ts
export interface ProviderAdapter {
  readonly id: 'codex' | 'claude' | 'fake';
  capabilities(): ProviderCapabilities;
  /** No model call. Reports login mode, never credentials. */
  checkHealth(configured: BillingMode, signal: AbortSignal): Promise<ProviderHealth>;
  run(request: AgentRunRequest, sink: AgentEventSink, signal: AbortSignal): Promise<AgentRunResult>;
}

export interface ProviderCapabilities {
  structuredOutput: boolean;
  resume: boolean;
  approvalCallback: boolean;
  reportsServedModel: boolean;
  reportsRateLimitReset: boolean;
  reportsUsage: boolean;
}

export interface AgentRunRequest {
  attemptId: string;
  role: AgentRole;
  model: string;
  effort: 'low' | 'medium' | 'high';
  access: 'read-only' | 'workspace-write';
  workspace: string;
  prompt: { system: string; task: string };
  outputSchema: Record<string, unknown>; // JSON Schema
  billingMode: 'subscription' | 'apiKey';
  allowPaidOverage: boolean; // only after the user allowed it for this job
  repair?: { sessionId: string; errors: string[] };
  onSpawn(process: { pid: number; startedAt: string } | null): void; // null: no process
}

export interface AgentRunResult {
  output: unknown; // only the engine validates it
}

export type ProviderErrorKind =
  | 'NOT_AUTHENTICATED' | 'AUTH_MODE_MISMATCH' | 'PAID_OVERAGE_DETECTED' | 'RATE_LIMITED'
  | 'MODEL_UNAVAILABLE' | 'EFFORT_UNSUPPORTED' | 'MODEL_SUBSTITUTED' | 'PROVIDER_REFUSED'
  | 'INVALID_AGENT_OUTPUT' | 'TIMEOUT' | 'CANCELLED' | 'TRANSIENT' | 'CAPABILITY_MISSING'
  | 'SANDBOX_UNAVAILABLE' | 'POLICY_VIOLATION' | 'PROVIDER_ERROR';
```

Session, served model and usage arrive as events, so that a run that fails reports them too. Every failure is a `ProviderError` with a `kind` and, for a limit, `resetsAt`. Unknown errors map to `PROVIDER_ERROR`, which does not retry.

### Codex settings

| Setting | Value |
|---|---|
| Launcher adds | `--ignore-user-config`, `--ignore-rules`. It also waits for the engine before it starts Codex, and stops everything Codex started |
| `model`, `modelReasoningEffort` | From the profile, always sent |
| `sandboxMode` | **Never set.** It replaces the permission profile below by one that can read the whole disk |
| `approvalPolicy` | `never` |
| `webSearchMode` | `disabled` |
| Permission profile | Read the worktree, its Git data and the Codex program. No writing and no network |
| Output schema | Reduced to what strict mode accepts. Limits move into descriptions; Zod still enforces them |
| Config overrides | `project_doc_max_bytes=0`; `forced_login_method="chatgpt"` only after the status check |
| `env` | Allowlist: `PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `TMPDIR`, `CODEX_HOME`, proxy and CA variables |

### Claude settings

| Setting | Value |
|---|---|
| `tools` | Planner: `Read`, `Glob`, `Grep`. Implementer: also `Edit`, `Write` |
| `permissionMode` | Planner: `plan`. Implementer: `dontAsk` with explicit allow rules |
| `hooks.PreToolUse` | Deny by default; allow listed tools after the path check, plus `StructuredOutput`. A hook that fails also denies (`onFailure: 'block'`) |
| `settingSources`, `strictMcpConfig`, `mcpServers`, `skills`, `plugins` | `[]`, `true`, `{}`, `[]`, `[]` |
| `fallbackModel` | Never set |
| `spawnClaudeCodeProcess` | Starts the process inside `SandboxRunner` and under the same launcher as Codex. It may write to its own config directory, where it renews its login |
| `env` | Allowlist as above, with `CLAUDE_CONFIG_DIR` in place of `CODEX_HOME`. Adds `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `CLAUDE_CODE_MAX_RETRIES=2` and `ENABLE_TOOL_SEARCH=false`. `TMPDIR` and `CLAUDE_CODE_TMPDIR` name a private directory |

The first message says which tools, servers, plugins, permission mode, model and kind of login are in use. If any of it differs from what was asked for, the run stops. Plugins with the path `builtin` are part of the program and accepted.

A `model_refusal_fallback` message, or another model in a message of the main conversation, gives `MODEL_SUBSTITUTED`. A dated name of the same model does not. Claude Code may use small helper models internally, so other keys in `modelUsage` are only recorded as usage.

### Timeouts

Planning and reviews 30 minutes, implementation 45, each check 15, setup 15, health probe 20 seconds. All configurable.

## 12. Git

Every call uses `execFile` with an argument array, `--` before paths, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, and `-c core.hooksPath=/dev/null -c commit.gpgsign=false -c core.fsmonitor=false`. It also gives every configured filter driver an empty command, because a `.gitattributes` file in the repository could otherwise start one, turns off automatic maintenance, and ignores replace refs. Diffs add `--no-ext-diff --no-textconv`. Refs from users are resolved with `rev-parse --verify --end-of-options <ref>^{commit}` and used only as hashes after that.

**Preparation**

1. Resolve the canonical root and the shared Git directory.
2. Reject: bare repositories, unborn HEAD, an operation in progress, submodules, LFS and required filters, partial clones, a missing base ref, a branch with nothing new, or no merge base (for a shallow clone with the remedy). Each has its own error code.
3. Detached HEAD is allowed for review. Apply then needs an explicit target.
4. Pin source, base and merge base. A dirty workspace only adds a warning listing how many files are not reviewed.
5. `git worktree add -b reviewloop/job-<id> <data>/worktrees/<job-id> <source-commit>`.

**Record:** before Git creates the worktree, ReviewLoop writes `<data>/worktrees/<job-id>.json` with root, Git directories, branch and source commit. It proves who made the worktree. Every later call takes the Git directory from it, passes `--git-dir` and `--work-tree`, and first checks that the `.git` file is unchanged. A command in the worktree can therefore not redirect Git.

**Snapshot:** every file is read again each time, because Git compares file times only by the second and a command could hide a change. A repository inside the worktree is `AMBIGUOUS_STATE`.

**Checkpoint:** `write-tree`, `commit-tree` as `ReviewLoop <reviewloop@localhost>`, `update-ref` with the expected old commit. No hook, editor or signature can take part. Trailers:

```text
ReviewLoop-Job: job_...
ReviewLoop-Attempt: att_...
```

**Apply** (`READY_TO_MERGE` only, explicit confirmation)

1. Take the repository lease. Re-run the gate.
2. Require the target ref to equal the pinned source commit.
3. If the target is checked out, require a clean index and working tree, then `merge --ff-only`. If it is not checked out, `update-ref <ref> <new> <expected-old>`.
4. `--mode cherry-pick` builds the result in a temporary worktree first and stops on any conflict.
5. Verify the final tree equals the reviewed tree. Never push.

**Patch export** works in any state with a checkpoint: `git diff --binary <source> <checkpoint>`. Patches from jobs that are not ready are labelled so in the CLI output.

**Discard** needs confirmation, refuses if the worktree has unknown changes, then removes the worktree and its branch.

## 13. Checks

```yaml
setup:
  - { name: install, argv: [pnpm, install, --frozen-lockfile], network: true, timeout: 15m }
checks:
  - { name: test, argv: [pnpm, test], required: true, timeout: 15m }
  - { name: lint, argv: [pnpm, lint], required: false }
```

- Commands are argument arrays. A shell string needs an explicit `shell: true` and its own approval.
- Commands in the user's own configuration are approved by being there. Each distinct command that a **repository** proposes needs one approval per repository, keyed by a hash of argv, network and working directory. Until Phase 5 such commands are shown and not run.
- Network: none by default. `network: true` allows the public package registries. A list of hosts allows these instead.
- Environment: `PATH`, `LANG`, `CI=1`, a private `HOME` for the job and a private `TMPDIR` for the command, plus names the user lists. No provider or cloud credentials.
- Files: write to the worktree and private directories. Reads of known credential locations are denied. The shared Git directory is read-only.
- Logs: both streams in one log, the first and last 1.5 MB, redacted, then stored as artifacts. Whole lines only, because half a secret is not recognized.
- Exit codes 126 and 127, or a missing program, are `ERROR`: something is not installed, which says nothing about the code.
- **Failure signature:** exit code and names of failing tests, if standard output is a complete report in a known format (JUnit XML, TAP, Vitest or Jest JSON) of at most 8 MB. A failure is pre-existing if every failing test also failed on the source with the same exit code. Otherwise the signature is check name, outcome and exit code. A check that fails the same way before and after then counts as pre-existing, and the result is marked `comparison: coarse` so that nobody mistakes it for a precise comparison.

## 14. Configuration and prompts

Later entries win, except that repository config can only tighten:

1. Built-in defaults
2. Built-in or custom profile
3. User config: `~/.config/reviewloop/config.yaml`
4. User's settings for one repository: `~/.config/reviewloop/repos/<id>.yaml`
5. Repository file `.reviewloop.yaml` at the base commit: **tighten or propose only**
6. Flags on `start`

"Tighten" means lower limits, more required checks, a lower severity threshold, more risk paths, or a forced final review. It cannot set models, billing mode, network, sandbox, prompts or paths outside the repository. Flags cannot set `billingMode` or weaken the sandbox.

The example in section 10 of the build plan is the starting schema, with these changes:

- `agents.*.model` holds the exact identifier. `requestedModel` stays as a display label.
- Added: `providers.<id>.billingMode`, `limits`, `setup`, `checks`, `riskPaths`, `sandbox`.

| Profile | Initial | Plan | Implement | Follow-up | Final | Iterations |
|---|---|---|---|---|---|---|
| `standard` | Sol medium | Opus medium | Sonnet medium | Terra medium | Sol medium, risk-based | 5 |
| `quick` | Sol medium | Sonnet medium | Sonnet medium | Terra medium | off | 2 |
| `deep` | Sol high | Opus high | Sonnet high | Sol medium | Sol high, always | 5 |

**Prompts.** Lookup order: per-repository user file, global user file, built-in. Template variables use `{{name}}`; an unknown or missing required variable is an error, and values are inserted once, never re-expanded. The final prompt has four labelled parts: the user's or built-in prompt, unchanged; mandatory constraints; the task context; and untrusted material inside random-boundary markers. `reviewloop prompts preview <stage>` prints it.

**Prompts.** Each role has its own file. ReviewLoop looks in `~/.config/reviewloop/repos/<id>/`, then `~/.config/reviewloop/`, then among the built-in files. The text is used unchanged, except for `{{variables}}`, which hold only values set by the engine. `prompts/shared-constraints.md` follows every prompt and cannot be replaced. Text from the repository goes into separate sections between random markers.

**Freezing.** When a job is created, its settings, the proposed commands and the hash of every prompt are stored together. The hash of that text is the job's `config_hash`, so a result is never reused under another prompt.

## 15. Local API

Base `/api/v1`, JSON, bearer token on everything except `GET /health`. Lists use `?cursor=&limit=` (default 50, maximum 200) and return `{items, nextCursor}`.

| Method and path | Purpose | Notable errors |
|---|---|---|
| `GET /health` | Alive. Unauthenticated callers see only `{status}` | |
| `GET /providers/health` | Login mode, models, capabilities | |
| `GET /profiles` | List profiles | |
| `POST /profiles` | Create or replace a custom profile | 422 `CAPABILITY_MISSING` |
| `POST /jobs` | Start: `repoPath`, `source`, `base`, `profile`, `overrides`, `supersedes` | 409 `REPOSITORY_BUSY`, 422 `INVALID_REF` |
| `GET /jobs` | Filter by `state`, `repositoryId` | |
| `GET /jobs/:jobId` | Summary with `version` and `lastSeq` | 404 |
| `POST /jobs/:jobId/pause` | Pause | 409 `ILLEGAL_TRANSITION` |
| `POST /jobs/:jobId/resume` | Resume, with a `remedy` when blocked | 409 `REMEDY_REQUIRED` |
| `POST /jobs/:jobId/cancel` | Cancel | 409 |
| `GET /jobs/:jobId/iterations` | Iterations with attempts, plans, reports, checks, checkpoints | |
| `GET /jobs/:jobId/findings` | Findings, history and links | |
| `GET /jobs/:jobId/diff` | `?scope=full\|iteration&iteration=` | |
| `GET /jobs/:jobId/logs` | Redacted log ranges by attempt | 416 |
| `GET /jobs/:jobId/events` | SSE stream | |
| `GET /jobs/:jobId/questions` | Open and answered | |
| `POST /jobs/:jobId/questions/:questionId/answer` | `choiceId` or `text` | 409 `ALREADY_ANSWERED` |
| `GET /jobs/:jobId/patch` | Patch with readiness label | 409 `NO_CHECKPOINT` |
| `POST /jobs/:jobId/apply` | `mode`, `targetRef`, `expectedTargetCommit`, `confirm: true` | 409 `STALE`, `TARGET_MOVED`, `WORKSPACE_DIRTY`, `CONFLICT` |

Added to the build plan's list:

| Method and path | Purpose |
|---|---|
| `GET /events` | SSE for all jobs, for status bars |
| `GET /jobs/:jobId/approvals` | Pending and decided approvals |
| `POST /jobs/:jobId/approvals/:approvalId` | `decision`, `subjectHash`, `reason` |
| `POST /jobs/:jobId/accept` | Finish without applying |
| `POST /jobs/:jobId/discard` | Remove worktree and branch, `confirm: true` |
| `POST /daemon/shutdown` | Graceful stop |

- State-changing calls take `Idempotency-Key`, and `If-Match` with the job version where a stale view matters.
- Errors use `ApiError`. Codes: 400 malformed, 401, 403 host or origin, 404, 409 state conflict, 413, 422 semantic, 429, 500 with a request ID and no internals.
- `repoPath` must be absolute. It is canonicalized and must be a Git root owned by the current user.
- The OpenAPI document is generated from the Zod schemas and is the source for the Kotlin client.

### Event stream

- Each message has `id: <seq>`. Clients reconnect with `Last-Event-ID`.
- To start: read `GET /jobs/:id`, note `lastSeq`, connect with it. No gap and no duplicate state.
- If the requested position has been pruned, the server sends `event: reset` and the client reloads the snapshot.
- Comment heartbeat every 15 seconds. A client more than 1,000 events or 1 MB behind is disconnected and can replay from the database.
- High-volume agent output is sent as coalesced progress events, at most 5 per second per job.

## 16. CLI

Commands are those in section 1 of the build plan, plus: `daemon stop|status|install|uninstall`, `jobs approve`, `jobs accept`, `jobs discard`, `jobs findings`, `prompts preview`, `config validate`, `cleanup`.

`--json` prints one document (or one per line for `follow`) on stdout. Everything else goes to stderr.

| Exit code | Meaning |
|---|---|
| 0 | Success. For `follow` and `start --wait`: ready or completed |
| 1 | Unexpected error |
| 2 | Usage error |
| 3 | Daemon unreachable |
| 4 | Needs the user: question, approval, blocked, rate limited, paused |
| 5 | Stale or conflict |
| 6 | Failed or cancelled |
| 7 | `doctor` found a problem |

## 17. Questions and notifications

- A question is stored before anyone is notified. The same `topicKey` is not asked again in a job: the stored answer is supplied instead. An agent that reports new evidence creates a new question linked to the old one.
- Several questions from one stage are shown together. The job resumes when every blocking one is answered.
- Answers record who, when and through which client. They are passed to agents as quoted user decisions.

Notifications fire for: question, approval, rate limit, blocked, failed, ready, stale. The dedupe key is `job:kind:subject`, where the subject is the question, approval or event ID. Delivery: 5 tries with backoff, then `FAILED`, still visible in every client. macOS uses `osascript` with the text passed as arguments, never inserted into the script; Linux uses `notify-send`. Notification text contains no code or finding details, since it can appear on a lock screen.

## 18. Observability

- `reviewloop.log`: one JSON object per line with time, event, job, attempt and states. Redacted, 5 files of 10 MB. Never prompts, answers, output or code.
- Metrics come from the database: durations, iterations, findings by outcome, retries, check failures, human wait time, and usage where reported. Missing usage shows as "not reported", never estimated.
- `reviewloop doctor --report` writes a bundle with versions, config (secrets removed), states and error codes, and no source code or prompts.
- Langfuse is not included. If added later, it is an opt-in adapter.
