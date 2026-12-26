# ReviewLoop

A local engine that has one AI provider review a Git branch, another plan and make the fixes, runs your checks, and repeats until the branch is ready or needs you. Your own checkout is never touched.

> **Status: early development.** The engine runs the whole loop, but only against simulated agents, Git and checks in tests. It cannot review a real branch yet. See [progress](docs/PROGRESS.md).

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
| [Roadmap](docs/ROADMAP.md) | Milestones and definition of done |
| [Decisions](docs/decisions/) | Architecture decision records |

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

After `pnpm build`, this checks logins, models, the sandbox and the configuration. It calls no model:

```bash
pnpm reviewloop doctor
```

| Path | Contents |
|---|---|
| `apps/cli` | The `reviewloop` command. Only `doctor` exists so far |
| `packages/contracts` | Shared schemas and types |
| `packages/config` | Loads and merges configuration, applies trust rules |
| `packages/core` | The engine: states, rules, readiness gate, stages, scheduler |
| `packages/storage` | SQLite database and artifact files |
| `packages/security` | Sandbox, child environments, redaction, path rules, process control |
| `packages/provider-codex`, `packages/provider-claude` | Adapters for the two SDKs |
| `packages/runtime` | Puts the parts together. Contains the doctor |
| `packages/provider-fake` | Scripted agents for tests |
| `config/` | Built-in defaults and profiles |
| `prompts/` | Built-in prompts, one per role |
| `tests/engine`, `tests/e2e` | Stages, commands, recovery, and whole jobs |
| `tests/contract` | Real provider programs against a local server (`pnpm test:contract`) |
| `tests/live` | Small runs with your own logins (`pnpm test:live`). Uses your plan, asks first |
| `tests/support` | Simulated agents, Git and checks, clock and IDs for tests |

[ARCHITECTURE.md](docs/ARCHITECTURE.md#packages) lists which package may import which. The build fails on any other import.
