# ReviewLoop

A local engine that has one AI provider review a Git branch, another plan and make the fixes, runs your checks, and repeats until the branch is ready or needs you. Your own checkout is never touched.

> **Status: early development.** `reviewloop start` reviews and fixes a real branch, with real Git and your own checks. In tests this works with scripted agents. **It has not been run with real accounts yet.** See [progress](docs/PROGRESS.md).

- Reviews: Codex. Planning and fixes: Claude.
- Uses the Codex and Claude logins you already have on your machine. Never switches to paid API billing by itself.
- Runs locally, but your source code is sent to OpenAI and Anthropic.
- Intended for personal use, on repositories you trust. macOS first, Linux also planned.

## Documentation

| Document | Contents |
|---|---|
| [Build plan](ReviewLoop-Build-Plan.md) | Original specification |
| [Architecture](docs/ARCHITECTURE.md) | Components, packages, processes |
| [Technical design](docs/TECHNICAL_DESIGN.md) | States, recovery, database, contracts, API |
| [Security](docs/SECURITY.md) | Threat model, permissions, residual risks |
| [Provider capabilities](docs/research/PROVIDER_CAPABILITIES.md) | What the SDKs support, with evidence |
| [Implementation plan](docs/IMPLEMENTATION_PLAN.md) | Tasks, tests and gates per phase |
| [Phase 1 plan](docs/plans/PHASE_1.md) | Detailed plan for the foundations |
| [Phase 2 plan](docs/plans/PHASE_2.md) | Detailed plan for the engine |
| [Phase 3 plan](docs/plans/PHASE_3.md) | Detailed plan for the real providers |
| [Phase 4 plan](docs/plans/PHASE_4.md) | Detailed plan for Git, checks and the first real run |
| [Phase 5 plan](docs/plans/PHASE_5.md) | Detailed plan for questions, approvals, limits and recovery |
| [Phase 6 plan](docs/plans/PHASE_6.md) | Detailed plan for the daemon, its API and applying results |
| [Phase 7 plan](docs/plans/PHASE_7.md) | Detailed plan for the VS Code and Cursor extension |
| [Phase 8 plan](docs/plans/PHASE_8.md) | Detailed plan for the JetBrains plugin |
| [Phase 9 plan](docs/plans/PHASE_9.md) | Detailed plan for the dashboard |
| [Phase 10 plan](docs/plans/PHASE_10.md) | Detailed plan for load tests, the security review and the guides |
| [Live check](docs/LIVE_CHECK.md) | What to try with your own accounts, in order |
| [Roadmap](docs/ROADMAP.md) | Milestones and definition of done |
| [Decisions](docs/decisions/) | Architecture decision records |

## Use

ReviewLoop runs from a checkout of this repository. It needs Node.js 22.13+ or 24, Git, pnpm 10.28.0 and about 2 GB of disk. On Linux it also needs `bubblewrap`, `socat` and `ripgrep`. In the checkout:

```bash
npm install --global pnpm@10.28.0
```

```bash
pnpm install --frozen-lockfile && pnpm build
```

Messages of ReviewLoop call it `reviewloop`. To have that command everywhere, add this to your shell's startup file, with the path of your checkout. Without it, write `pnpm reviewloop` in the checkout.

```bash
alias reviewloop='node /path/to/Looper/apps/cli/dist/main.js'
```

Then check that everything is there. This calls no model:

```bash
pnpm reviewloop doctor
```

Say which commands must pass, in `~/.config/reviewloop/config.yaml`:

```yaml
version: 1
setup:
  - { name: install, argv: [pnpm, install, --frozen-lockfile], network: true }
checks:
  - { name: test, argv: [pnpm, test] }
```

They run in a sandbox, in a fresh copy of the branch. `network: true` allows only the public package registries; a list of host names allows those instead. Settings for one repository go in `~/.config/reviewloop/repos/<id>.yaml`; `start` prints the exact path when it needs one.

Then review a branch. **This uses your Codex and Claude plans** and sends code to both providers:

```bash
pnpm reviewloop start --repo /path/to/repository --source my-branch --base main
```

The review runs in the background, so you can close the terminal. Ctrl-C only stops watching. The result is a branch `reviewloop/job-…` in your repository. Nothing is merged until you say so, and nothing is ever pushed.

When a job needs you, it shows a desktop notification and says which command to use:

| Command | Purpose |
|---|---|
| `jobs list`, `jobs status <job>` | What there is, and what to do next |
| `jobs questions <job>`, `jobs answer <job> <question>` | Questions of the models |
| `jobs approve <job> <approval>`, `jobs deny …` | A change outside the plan, or a check that already failed before |
| `jobs follow <job>`, `jobs pause <job>` | Watch it, or stop it for now |
| `jobs resume <job>` | Go on. Takes advice for the model, or a higher limit |
| `jobs findings <job>`, `jobs diff <job>` | What was found and changed |
| `jobs apply <job>` | Move your branch to the result. Refused if you have uncommitted changes there |
| `jobs patch <job> --output <file>` | The result as a patch |
| `jobs accept <job>`, `jobs cancel <job>` | Close a job without applying it |
| `jobs discard <job>`, `cleanup` | Remove what finished jobs left behind |
| `daemon stop`, `daemon status` | The background process |
| `daemon install` | Start it when you log in |

### Dashboard

```bash
pnpm reviewloop dashboard
```

Opens a page with all reviews in your browser. It only works on this machine, and only for you.

### VS Code and Cursor

```bash
pnpm package:vscode
```

Install `apps/vscode-extension/out/reviewloop.vsix` with "Extensions: Install from VSIX…". Then tell it how to run ReviewLoop, in your user settings:

```json
{ "reviewloop.command": ["node", "/path/to/Looper/apps/cli/dist/main.js"] }
```

### PyCharm and other JetBrains IDEs

Needs version 2025.2 or newer, and Java 21 to build.

```bash
cd apps/jetbrains-plugin && ./gradlew buildPlugin
```

Install `build/distributions/reviewloop-0.0.0.zip` with Settings, Plugins, "Install Plugin from Disk…". Then say how to run ReviewLoop in Settings, Tools, ReviewLoop.

### Commands of a repository

A repository can propose setup and check commands in `.reviewloop.yaml`. `start` asks once for each before it runs.

### When something is wrong

| Problem | What to do |
|---|---|
| `doctor` finds a problem | It says how to solve each one |
| A job is blocked | `jobs status <job>` says why and shows the command that goes on |
| `ReviewLoop does not run` | `daemon start`. If that fails, the log is in `~/Library/Logs/ReviewLoop`, on Linux in `~/.local/state/reviewloop/logs` |
| On Ubuntu no command runs in the sandbox | [Containment by platform](docs/SECURITY.md#containment-by-platform) |
| Checks fail in the sandbox but not for you | They have no network and none of your variables. Allow them in the settings, with `network` and `env` |
| Update | `daemon stop`, `git pull`, then install and build again. Unfinished jobs go on |
| Remove | `daemon uninstall`, `daemon stop`, then delete the checkout, `~/.config/reviewloop` and the data: `~/Library/Application Support/ReviewLoop`, on Linux `~/.local/share/reviewloop` |

## Development

Needs Node.js 22.13+ or 24, Git, and pnpm 10.28.0. On Linux the sandbox also needs `bubblewrap`, `socat` and `ripgrep`.

```bash
npm install --global pnpm@10.28.0
```

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm check
```

`pnpm check` runs the format check, lint, build and type check, import boundaries and tests. It needs no provider login and makes no provider call. `pnpm format` fixes formatting; `pnpm vitest` reruns tests as you edit.

`pnpm reviewloop` needs `pnpm build` first.

| Path | Contents |
|---|---|
| `apps/cli` | The `reviewloop` command |
| `apps/daemon` | The background process: runs the engine, serves the local API |
| `apps/vscode-extension` | The extension for VS Code and Cursor |
| `apps/dashboard` | The page that `reviewloop dashboard` opens |
| `apps/jetbrains-plugin` | The plugin for JetBrains IDEs, built with Gradle |
| `packages/api-client` | Client for that API, for Node.js and browsers |
| `packages/contracts` | Shared schemas and types |
| `packages/config` | Loads and merges configuration, applies trust rules |
| `packages/core` | The engine: states, rules, readiness gate, stages, scheduler |
| `packages/storage` | SQLite database and artifact files |
| `packages/security` | Sandbox, child environments, redaction, path rules, process control |
| `packages/git` | Checks the repository, makes worktrees, snapshots and checkpoints |
| `packages/validation` | Runs setup and checks in the sandbox, finds failing tests |
| `packages/provider-codex`, `packages/provider-claude` | Adapters for the two SDKs |
| `packages/notifications` | Desktop notifications |
| `packages/runtime` | Puts the parts together: starting a job, lock, log, doctor |
| `packages/provider-fake` | Scripted agents for tests |
| `config/` | Built-in defaults and profiles |
| `prompts/` | Built-in prompts, one per role |
| `tests/engine`, `tests/api`, `tests/e2e` | Stages, commands, recovery, the local API, and whole jobs |
| `tests/contract` | Real provider programs against a local server (`pnpm test:contract`) |
| `tests/live` | Small runs with your own logins (`pnpm test:live`). Uses your plan, asks first |
| `tests/support` | Simulated agents, Git and checks, clock and IDs for tests |

[ARCHITECTURE.md](docs/ARCHITECTURE.md#packages) lists which package may import which. The build fails on any other import.
