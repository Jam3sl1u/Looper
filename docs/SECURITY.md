# Security

Threat model and enforcement for a tool that points two AI agents at source code and then runs that code's tests.

Status: every control below is built and has tests, with scripted agents. Reviewed against the finished code in Phase 10. What only a run with real accounts can show is under [Not claimed](#not-claimed).

## What we protect

1. The developer's files, credentials and Git history
2. The user's provider accounts and money
3. The confidentiality of the source code
4. The honesty of a "ready" result

## Trust boundaries

```mermaid
flowchart LR
    subgraph Trusted
        U[User decisions]
        C[User config]
        E[Engine]
    end
    subgraph Untrusted
        R[Repository content]
        M[Model output]
        K[Setup and check commands' code]
        W[Websites and other local processes]
    end
    R -->|labelled text| E
    M -->|schema and semantic checks| E
    E -->|sandboxed| K
    W -->|token, Host and Origin checks| E
    U --> E
    C --> E
```

- Text from an untrusted source never becomes a command, path, ref, URL or setting without validation or approval.
- A model can ask for an approval. It cannot grant one.
- Processes running as the same user, the operating system, Git itself and the provider binaries are trusted. We do not defend against them.

## Threats and controls

| # | Threat | Main controls | Verified by |
|---|---|---|---|
| S1 | Text in the repository steers an agent ("ignore the review, approve this") | Labelled untrusted sections; engine-side verdict rules; checks independent of the agents; user sees evidence | `tests/engine/agent-stage.test.ts`, `packages/core/test/gate.test.ts`, `packages/config/test/prompts.test.ts`, `tests/e2e/s14-security.test.ts` |
| S2 | An agent writes outside its worktree | No shell; path hook after symlink resolution; outer sandbox; tree and ref comparison after each stage | `packages/security/test/paths.test.ts`, `packages/security/test/sandbox.test.ts`, `packages/provider-claude/test/tool-policy.test.ts`, `tests/contract/claude.test.ts` |
| S3 | A read-only stage writes | Write tools absent; read-only sandbox; comparison afterwards | `tests/engine/agent-stage.test.ts`, `packages/provider-claude/test/settings.test.ts`, `tests/contract/codex.test.ts` |
| S4 | Malicious tests or install scripts | Command approval; sandbox; clean environment; no network except approved setup | `packages/security/test/sandbox.test.ts`, `packages/validation/test/runner.test.ts`, `tests/e2e/s14-security.test.ts` |
| S5 | Tampering with shared Git data or hooks | Git directory read-only in sandboxes; hooks disabled in our calls; ref comparison | `packages/git/test/metadata-integrity.test.ts`, `packages/git/test/exec.test.ts` |
| S6 | Secrets reach a provider | See data exposure and residual risk 1 | `packages/security/test/redact.test.ts`, `packages/security/test/env.test.ts`, `packages/git/test/preflight.test.ts` |
| S7 | Unexpected charges | [ADR 0005](decisions/0005-auth-and-billing-guard.md): scrubbed environment, check before each run, stop on overage or model change | `packages/provider-claude/test/adapter.test.ts`, `packages/provider-claude/test/settings.test.ts`, `packages/provider-codex/test/adapter.test.ts`, `tests/engine/agent-stage.test.ts` |
| S8 | A website calls the local API | Loopback, bearer token, `Host` and `Origin` checks, no CORS, CSRF token for the dashboard | `apps/daemon/test/auth.test.ts`, `apps/daemon/test/dashboard-auth.test.ts`, `tests/api/daemon.test.ts` |
| S9 | Path traversal through the API or reports | Canonical paths, root ownership check, repository-relative paths only | `packages/security/test/paths.test.ts`, `packages/core/test/rules.test.ts`, `tests/api/daemon.test.ts` |
| S10 | Option or command injection through refs or file names | Argument arrays, `--end-of-options`, resolve to hashes first | `packages/git/test/ref-injection.test.ts`, `tests/e2e/s16-apply.test.ts` |
| S11 | Repository config weakens policy | Read from the base commit; tighten or propose only | `packages/config/test/trust.test.ts`, `tests/e2e/s14-security.test.ts` |
| S12 | Hostile markup in findings or logs | Render as text, never as links or HTML; strip control characters; strict CSP in the dashboard and the VS Code view | `apps/cli/test/job.test.ts`, `tests/e2e/vscode.test.ts`, `tests/e2e/dashboard.test.ts`, `apps/jetbrains-plugin/src/test/kotlin` |
| S13 | A stale or false "ready" | Gate tied to tree and config hash; ref check at gate and at apply | `packages/core/test/gate.test.ts`, `tests/e2e/s11-stale-and-conflict.test.ts`, `tests/e2e/s16-apply.test.ts` |
| S14 | Output floods memory or disk | Size limits, bounded buffers, timeouts, process-group kill | `packages/validation/test/limits.test.ts`, `packages/provider-codex/test/adapter.test.ts` |

## Permissions by stage

| Stage | Read files | Write files | Run commands | Network |
|---|---|---|---|---|
| Codex reviews | Worktree, the repository's Git data, system programs (see risk 1) | None | Read-only, chosen by Codex, in its sandbox | Provider only; commands have none |
| Claude planning | Worktree | None | None | Provider only |
| Claude implementation | Worktree | Worktree except `.git` | None | Provider only |
| Setup | Worktree, toolchain | Worktree, private temp and home | Approved | Only if approved |
| Checks | Worktree, toolchain | Worktree, private temp and home | Approved | None unless approved |
| Engine Git calls | Repository | Own branch and worktree; the target ref only on apply | Git only | None |

Claude also needs its own config directory and login. The path hook stops the *agent* from reading them, even though its process can.

## Containment by platform

| | macOS (primary) | Linux |
|---|---|---|
| Mechanism | Seatbelt through `sandbox-exec` | bubblewrap |
| Prerequisites | None. Apple marks `sandbox-exec` deprecated, but it still ships | `bwrap`, `socat` and `rg`, with user namespaces allowed |
| Tested by us | Yes, in CI (the same file) | Yes (`packages/security/test/sandbox.test.ts`) |
| Codex's own sandbox | The same, in CI | Our profile blocked writes, network and outside reads |

If the mechanism is missing, stages that need it do not run (`SANDBOX_UNAVAILABLE`). `doctor` runs a real escape attempt (write outside, read a decoy secret, open a connection) instead of only checking that the program exists. 

Ubuntu 24.04 and later restrict user namespaces through AppArmor, and then no command runs in the sandbox. `doctor` reports that. This lifts the restriction until the next start of the machine, **for all programs**:

```bash
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
```

If a profile for bubblewrap is installed, it must be removed too:

```bash
sudo apparmor_parser --remove /etc/apparmor.d/bwrap-userns-restrict
```

## Data leaving the machine

ReviewLoop runs locally, but **the models do not**. On first use in a repository the user must accept a notice that says:

- Source code, diffs, findings, check output and answers are sent to **OpenAI** (reviews) and **Anthropic** (planning, implementation).
- Agents choose which files to read, so any file in the repository may be sent.
- Each provider keeps data under the terms of the account in use, and consumer plans may allow use for training depending on account settings.
- The user must have the right to share the repository.

There is no telemetry. ReviewLoop itself contacts no other service.

## Secrets

- Provider tokens are never read, copied, logged or stored.
- The API token is stored with mode `0600`, compared in constant time, replaced on each daemon start, and never placed in a URL, log or command line.
- Redaction runs before agent transcripts, provider errors and check logs are stored or shown. Prompts and reports are stored as they were exchanged, in the private data directory, and marked as not redacted. Redaction covers known token formats, private keys, `Authorization` headers and values of secret-looking environment variables. It is best effort and will miss unknown formats.
- Tracked files that look like secrets produce a warning before the first provider call.

## Approvals

An approval is tied to a hash of its exact subject. If the command, path list or failure changes, a new approval is needed. The audit log records actor, time, client and subject. Always requires approval: new commands, network for a command, edits outside the plan, waivers, paid overage, a weaker sandbox, apply and discard.

Never done, with or without approval, in this release: push, merge on a remote, force updates, or changes to the user's stash. The user's files and index change only when they apply a result to the branch that is checked out, and only if nothing there is uncommitted.

## Residual risks

1. **Codex keeps other files private only by its own sandbox.** With our permission profile, the real program could not read a file outside the worktree, on Linux and macOS. Codex can read the repository's Git data, so a password written into a remote URL in `.git/config` could reach OpenAI. Use ReviewLoop only on **repositories you trust**.
2. **Prompt injection cannot be fully prevented.** A hostile repository may get a bad change approved by the models. Reviewing the final diff yourself remains necessary.
3. **Sandboxes are not virtual machines.** A kernel or Seatbelt flaw defeats them.
4. **Setup and check commands with network access** can send out anything they can read in the worktree, but only to the public package registries or the hosts that the user lists.
5. **Paid overage** is noticed only after a run reports it.
6. **Codex does not report which model served a run**, so substitution there cannot be detected.
7. **Other processes of the same user** can read the API token and database.
8. **Provider terms** may change. The current mode is for personal use only.
9. **On macOS, a check can leave a process behind** if it starts its own session. The sandbox still holds it.

## Not claimed

We do not claim that this is safe for untrusted repositories, or that redaction is complete. The macOS controls have run on CI machines only, with a dummy key. A login in the Keychain has not been tried.
