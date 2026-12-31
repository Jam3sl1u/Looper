# Roadmap

| Milestone | Phases | What you can do |
|---|---|---|
| M0 Design | 0 | Review and correct the design |
| M1 Simulated loop | 1, 2 | Run the full workflow with scripted agents |
| M2 Vertical slice | 3, 4 | Review and fix a real branch from the CLI, watching it |
| M3 Dependable | 5 | Leave it running: it asks, recovers and stops safely |
| **M4 First usable release** | 6 | Background daemon, full CLI, safe apply |
| M5 Editors | 7, 8 | VS Code, Cursor and PyCharm |
| M6 Dashboard (optional) | 9 | Browser monitoring |
| M7 Release | 10 | Verified install, hardened, documented |

```mermaid
flowchart LR
    P0[0 Design] --> P1[1 Foundations] --> P2[2 Engine]
    P2 --> P3[3 Providers]
    P2 --> P4[4 Git and slice]
    P3 --> P4
    P4 --> P5[5 Reliability] --> P6[6 Daemon and API]
    P6 --> P7[7 VS Code and Cursor]
    P6 --> P8[8 PyCharm]
    P6 --> P9[9 Dashboard]
    P7 --> P10[10 Release]
    P8 --> P10
    P9 -.-> P10
```

Phase 4 can proceed with the fake provider if the live checks in Phase 3 are waiting on the user's Mac. Phases 7, 8 and 9 are independent of each other.

## Deferred

| Feature | Reason |
|---|---|
| GitHub pull requests, remote CI, push, merge | Local workflow first |
| Reviewing uncommitted changes | Needs a safe snapshot design |
| Submodules and Git LFS | Rejected clearly instead |
| More than one active job by default | Leases support it; the default stays 1 |
| Container-based checks | The sandbox interface allows it later |
| Sandboxed shell for the implementer | Security trade-off; decide with Phase 4 data |
| Native Windows | WSL2 may work through the Linux path but is untested |
| Langfuse, remote notifications, marketplace publishing | Optional extensions |

## Definition of done

Checked points are proven with scripted agents. Open ones need [the live check](LIVE_CHECK.md).

**M4** requires:

- [x] Install and start the engine from the documentation alone
- [ ] Standard profile runs with the four requested models, or stops with a clear reason
- [x] Any local Git repository, source and base can be selected
- [x] The loop repeats within its limits, and every stop states why
- [x] Questions can be answered after a restart
- [x] Interrupted jobs recover without duplicate or lost changes
- [x] Findings, plans, checks, diffs and commits can be inspected
- [x] Results can be applied or exported without touching unrelated work

**M7** also requires:

- [x] Initial and follow-up reviews use separate, customizable, versioned prompts
- [x] Ready is impossible with stale content, new required failures, or open blocking findings or questions
- [x] Every control in SECURITY.md has a passing test, or is listed as not claimed
- [x] No unauthorized change to the workspace, remote, pull requests or billing
- [ ] Live and manual verification recorded honestly, with versions
- [x] Install and usage guide for each delivered client
