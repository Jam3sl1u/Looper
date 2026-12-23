# ReviewLoop

A local engine that has one AI provider review a Git branch, another plan and make the fixes, runs your checks, and repeats until the branch is ready or needs you. Your own checkout is never touched.

> **Status: design only.** There is nothing to install or run yet. See [progress](docs/PROGRESS.md).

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
| [Phase 1 plan](docs/plans/PHASE_1.md) | Detailed plan for the current phase |
| [Roadmap](docs/ROADMAP.md) | Milestones and definition of done |
| [Decisions](docs/decisions/) | Architecture decision records |
