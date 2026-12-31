# Phase 10 technical plan: hardening and release

Tasks 10.1 to 10.5 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-10-hardening-and-release).

**Result:** what can be proven without real accounts is proven, and the rest is a short list of steps for the user.

## Build

| # | Task | How |
|---|---|---|
| 10.1 | Threat model against the code | Go through every row in [SECURITY.md](../SECURITY.md), name the tests that really cover it, and add what is missing. A test keeps the names correct |
| 10.2 | Load | One test file with real Git and a real daemon: 1,000 jobs in the history, a large change, a job with many rounds, eight jobs at once |
| 10.3 | Live verification | Needs the user's logins and a Mac. A guide with commands and a table for the results |
| 10.4 | Install and guides | Follow the README in an empty home directory, from a fresh clone, and fix what is missing. A troubleshooting section |
| 10.5 | Review ReviewLoop with itself | Part of the guide for 10.3, because it uses the user's plans |

## Decisions

| Decision | Why |
|---|---|
| Installed from a checkout, not from npm | One user. Publishing a name to a public registry is hard to undo, so it is the user's decision |
| No new features | Whatever the load tests find is fixed, nothing else |
| Load tests run with all others | They only stay true if they run. So they must be quick |

## Exit gate

The [definition of done](../ROADMAP.md#definition-of-done). Points that need real accounts or a Mac stay open until the user has run the guide.
