# Phase 5 technical plan: Reliability and human input

Tasks 5.1 to 5.6 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-5-reliability-and-human-input). Design: [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) sections 2, 6, 10, 12 and 17.

**Result:** you can leave a job alone. It asks, tells you, waits out limits, retries hiccups, stops when it goes in circles, and survives a killed process.

## What exists already

Questions are stored and resume the right stage. Approvals are requested, but nothing can decide them. Notifications are queued, but nothing sends them. Limits on iterations and repeated findings work. Recovery is tested with a simulated crash, not a killed process.

## Build

| # | Task | How |
|---|---|---|
| 5.1a | Decide approvals | `engine.decide(approvalId, {decision, subjectHash, reason})`. Refused if the subject differs from what was shown. A waiver needs a reason. Denied: job is `BLOCKED`, and a retry first undoes the commit that was refused |
| 5.1b | Commands a repository proposes | Asked once per repository and exact command, when a job starts. Approved ones join the frozen configuration. Declined ones do not run |
| 5.1c | Remedies | `resume` takes `--guidance`, `--raise-limit`, `--allow-overage`, `--discard-partial-work` |
| 5.1d | Command line | `jobs list`, `status`, `questions`, `answer`, `approve`, `deny`, `cancel`, `accept` |
| 5.1e | Audit log | One row per decision of the user: who, through what, about what |
| 5.2 | Notifications | New package `notifications`: takes due rows from the outbox, shows them with `osascript` or `notify-send`, 5 tries with backoff. No code or finding text in them |
| 5.3 | Convergence | `OSCILLATION` and `BROAD_EDIT` are checked **before** the commit, so a retry only has to discard files. `JOB_TIME_LIMIT` is checked before each stage |
| 5.4 | Limits and retries | `TRANSIENT` errors: 3 tries, 2 to 60 s apart with jitter. A rate limited job goes on by itself once the reset time has passed, while an engine runs |
| 5.5 | Recovery | A new engine frees the leases of the dead one at once, because it holds the instance lock. It waits for leftover agent processes to end. Tests kill a real process |
| 5.6 | Freshness | A ready job turns `STALE` when a branch moves, and back when it returns. If the source branch now **is** the result, the user merged it, so the job is `COMPLETED` |

## Changes to the design

| Change | Why |
|---|---|
| `KEEP_PARTIAL_WORK` is removed | Keeping a commit we did not make would put unreviewed work under our name. Cancelling keeps the worktree and branch already |
| Active time leaves out interrupted attempts | Otherwise the time in which the computer was off would count |
| A foreground `start` still returns when it is rate limited | Waiting for hours in a terminal is the daemon's job (Phase 6) |
| Finding thresholds stay as they are | Tuning needs findings of real models. There are none yet |

## Not in this phase

Apply, patch, discard, cleanup and crash point C10 (Phase 6). Everything the daemon does.

## Tests

- S04 to S09 and S11 to S13 complete, except apply in S11.
- S09 kills a child process with `SIGKILL` at C1 to C9, on real Git and SQLite, and restarts on the same data.
- Default tests send no real notification.

## Exit gate

The scenarios above pass, and no adverse case reaches `READY_TO_MERGE`.
