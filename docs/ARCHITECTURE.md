# Architecture

How ReviewLoop is divided, what may depend on what, and how it runs on a machine. Behavior is in [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md), threats in [SECURITY.md](SECURITY.md).

Status: design, being built. [PROGRESS.md](PROGRESS.md) says what exists.

## Principles

1. **The engine decides, models advise.** Workflow control is a pure function over persisted state. Model output is validated data and never selects a command, path or transition on its own.
2. **One writer.** A single process owns the database and the worktrees.
3. **Remove a capability before sandboxing it.** An agent with no shell needs no shell sandbox.
4. **Readiness belongs to exact content.** A verdict applies to one Git tree and one configuration.
5. **Uncertain means stop.** Ambiguous billing, model, partial state or containment pauses the job.

## Components

```mermaid
flowchart TB
    subgraph Clients
        CLI[CLI]
        VS[VS Code / Cursor extension]
        JB[JetBrains plugin]
        WEB[Dashboard]
    end
    subgraph Daemon[Daemon process]
        API[HTTP API and SSE]
        Engine[Engine: scheduler, transitions, effects]
        Store[(SQLite and artifacts)]
        Git[Git manager]
        Val[Check runner]
        Notify[Notification outbox]
        Ports[Provider port]
    end
    subgraph Contained[Contained child processes]
        CX[Codex, read-only sandbox]
        CL[Claude, no shell, outer sandbox]
        CK[Setup and check commands, sandboxed]
    end
    CLI --> API
    VS --> API
    JB --> API
    WEB --> API
    API --> Engine
    Engine --> Store
    Engine --> Git
    Engine --> Val
    Engine --> Notify
    Engine --> Ports
    Ports --> CX
    Ports --> CL
    Val --> CK
```

The daemon hosts the engine and holds the single-instance lock. The engine itself is a library.

## Packages

Splits exist only where a dependency rule needs enforcing.

| Package | Owns | May import |
|---|---|---|
| `packages/contracts` | Zod schemas, inferred types, enums, error codes, API DTOs | nothing internal |
| `packages/core` | Transition function, engine, scheduler, gate, finding identity, convergence, recovery; **port interfaces** | `contracts` |
| `packages/config` | Config loading, merging, trust rules, profiles, prompt rendering and versions | `contracts` |
| `packages/storage` | Migrations, repositories, transactions, artifact store. Implements core ports | `contracts`, `core` (ports only) |
| `packages/security` | Path policy, environment scrubbing, redaction, `SandboxRunner`, process supervision | `contracts` |
| `packages/git` | Worktrees, snapshots, checkpoints, freshness, apply and patch | `contracts`, `core` (ports), `security` |
| `packages/validation` | Setup and check execution, baseline comparison | `contracts`, `core` (ports), `security` |
| `packages/provider-codex` | Codex adapter and launcher | `contracts`, `core` (ports), `security` |
| `packages/provider-claude` | Claude adapter, tool policy hook | `contracts`, `core` (ports), `security` |
| `packages/provider-fake` | Scripted adapter for tests and offline demos | `contracts`, `core` (ports) |
| `packages/notifications` | Desktop notification adapters | `contracts`, `core` (ports) |
| `packages/runtime` | Composition root: wires adapters to the engine | all of the above |
| `packages/api-client` | Typed HTTP and SSE client | `contracts` |
| `apps/daemon` | Fastify server, lifecycle, auth | `runtime`, `contracts` |
| `apps/cli` | Commands and output | `api-client`, `contracts`; `daemon` to run it, `runtime` for `doctor`, which needs no daemon |
| `apps/vscode-extension` | VS Code and Cursor client | `api-client`, `contracts` |
| `apps/dashboard` | Web client | `api-client`, `contracts` |
| `apps/jetbrains-plugin` | Kotlin client, generated from the OpenAPI document | none (Gradle build) |

Mapping from the spec's suggested layout: `orchestrator` and `provider-core` become `core`; `shared-types` becomes `contracts`; `configuration` and `prompt-manager` become `config`; `observability` starts as logging in `runtime`.

### Dependency direction

```mermaid
flowchart LR
    contracts
    core --> contracts
    config --> contracts
    security --> contracts
    storage --> core
    git --> core
    git --> security
    validation --> core
    validation --> security
    providers[provider-*] --> core
    providers --> security
    notifications --> core
    runtime --> storage
    runtime --> git
    runtime --> validation
    runtime --> providers
    runtime --> notifications
    runtime --> config
    daemon --> runtime
    cli --> apiclient[api-client]
    apiclient --> contracts
```

`dependency-cruiser` fails the build on any other edge. Two rules matter most: `core` never imports an adapter, and no client imports `core`.

## Runtime layout

| Purpose | macOS | Linux |
|---|---|---|
| User config | `~/.config/reviewloop/` | `$XDG_CONFIG_HOME/reviewloop/` |
| Data | `~/Library/Application Support/ReviewLoop/` | `$XDG_DATA_HOME/reviewloop/` |
| Logs | `~/Library/Logs/ReviewLoop/` | `$XDG_STATE_HOME/reviewloop/logs/` |
| Service | launchd user agent | systemd user unit |

Data directory, mode `0700`, files `0600`:

```text
reviewloop.db            SQLite, WAL mode
instance.lock            single-instance lock
daemon.json              port, pid, API token
artifacts/<aa>/<sha256>  content-addressed large outputs
worktrees/<job-id>/      isolated review worktrees
tmp/<attempt-id>/        per-attempt HOME and TMPDIR for checks
```

Worktrees live outside the user's repository so editors, watchers and globs there never see them.

## Processes

- The daemon runs as the user, never as root, and binds to `127.0.0.1` only.
- Each provider run or check is a child in its own process group. The attempt row stores its pid and start time, so recovery can tell a surviving child from an unrelated process that reused the pid.
- Shutdown: stop scheduling, ask children to stop, wait 10 seconds, send SIGTERM, wait 5, send SIGKILL, then record attempts as `INTERRUPTED`.
- The computer must stay awake. Sleep appears as a long gap: leases are re-checked and timeouts use a monotonic clock.

### Installation

1. Phase 4 to 5: `pnpm install && pnpm build`, run the CLI from the checkout.
2. `reviewloop daemon install` registers the launchd or systemd user service. Without it, the first command starts the daemon, which goes on when the terminal closes.
3. Phase 10: a packed tarball for `npm install -g`. Marketplace and registry publishing stay out of scope.

Upgrade: stop the daemon, back up the database, migrate, start. A binary older than the database schema refuses to start.

## Technology choices

| Choice | Version | Record |
|---|---|---|
| Node.js, pnpm workspaces, TypeScript, Vitest, ESLint | 22.13+ or 24, 10, 6.0.3, 5, 10 | [0001](decisions/0001-monorepo-and-toolchain.md) |
| better-sqlite3 | 13 | [0002](decisions/0002-sqlite-driver.md) |
| Hand-written pure state machine and outbox | | [0003](decisions/0003-state-machine-and-outbox.md) |
| Official SDKs behind one port | exact pins | [0004](decisions/0004-provider-adapters.md) |
| Subscription login with a billing guard | | [0005](decisions/0005-auth-and-billing-guard.md) |
| Capability removal plus Seatbelt or bubblewrap | | [0006](decisions/0006-containment.md) |
| Git worktrees, readiness by tree hash | | [0007](decisions/0007-worktrees-and-content-identity.md) |
| Loopback HTTP, bearer token, SSE | Fastify 5 | [0008](decisions/0008-daemon-and-local-api.md) |
| Repository config can only tighten policy | | [0009](decisions/0009-prompt-and-config-trust.md) |
| Orchestrator-owned finding IDs | | [0010](decisions/0010-finding-identity.md) |

## Deviations from the build plan

| Build plan | This design | Why |
|---|---|---|
| 13 suggested packages | 13 packages, split differently | Boundaries follow import rules, see mapping above |
| Checks, then checkpoint commit | Commit first, then check that commit, then mark the checkpoint passed or failed | Results refer to a fixed tree, and a crash cannot lose the work. Failed checkpoints are labelled failed |
| `FINAL_VERIFICATION` as an optional stage | Every job passes through it. The independent review inside it is optional | One place computes readiness |
| Implementation agent runs tests | The implementer has no shell; the engine runs checks | Removes the largest attack surface. The cost is slower feedback, since a failure is found one step later |
