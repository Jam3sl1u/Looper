# Phase 6 technical plan: Daemon, API and applying results

Tasks 6.1 to 6.7 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-6-daemon-and-api). Design: [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) sections 12, 15 and 16, [ADR 0008](../decisions/0008-daemon-and-local-api.md).

**Result:** reviews run in the background and go on when the terminal closes. Every client talks to the same local API. A finished result can be applied, exported or discarded.

## Shape

```mermaid
flowchart LR
    CLI -->|HTTP and SSE, 127.0.0.1| D[apps/daemon]
    IDEs -->|the same| D
    D --> R[packages/runtime: engine, database, notifications]
    CLI -. starts it when needed .-> D
```

One program: `reviewloop daemon run` is the daemon. `reviewloop start` starts it in the background if it is not running.

## Build

| # | Task | How |
|---|---|---|
| 6.1 | Lifecycle | The instance lock of the engine decides who is the daemon. `daemon.json` (`0600`) holds port, process and a 256-bit token, and is removed at the end. A leftover file is recognized because nobody answers |
| 6.2 | Auth | Bearer token in constant time, `Host` must be ours, any `Origin` is refused |
| 6.3 | Routes | Fastify, with the Zod contracts for input. One `ApiError` for everything that goes wrong |
| 6.4 | Events | SSE that reads the database after the last number the client saw. `packages/api-client` works in Node and in a browser |
| 6.5 | Results | `apply`, `patch`, `discard`, `cleanup` |
| 6.6 | Command line | All `jobs` commands through the API, plus `follow`, `pause`, `findings`, `diff`, `patch`, `apply`, `discard`, `cleanup` |
| 6.7 | Service | `daemon install` writes a launchd or systemd user service and starts it |

## Applying a result

1. Only a job that is `READY_TO_MERGE`, whose branches did not move.
2. The operation is stored before Git is called, with the commit before and after. After a crash the branch tells which of the two happened (C10).
3. `fast-forward`: the target must be where the review started. It ends exactly at the reviewed content.
4. `cherry-pick`: for another target. The change becomes one commit on top of it, made without touching any file. A conflict stops it. The combination was not reviewed, and the output says so.
5. If the target is checked out, it must have no changes. If not, only the branch moves. Nothing is ever pushed.

## Changes to the design

| Change | Why |
|---|---|
| `GET /jobs/:id` returns findings, checks, questions and approvals too | One request and one consistent view, instead of five |
| `GET /jobs/:id/history` replaces `iterations`. `changes` and `file` are new | What a diff view in an editor needs |
| No `Idempotency-Key` and no `If-Match` | Every change is guarded by the state of the job or by a hash of what was shown. Starting twice is visible, and cancelled with one command |
| No replay limit, so no `reset` for pruned events, only for a position from another database | Events are never deleted |
| A slow client is not disconnected. The daemon reads on when the client has taken what was sent | Nothing piles up in memory, so there is nothing to protect |
| `POST /jobs` answers `NOT_ACCEPTED` with what the user must agree to. The client asks and sends it again with the answer | The same for every client |
| No `POST /profiles` and no OpenAPI document | Profiles are files. The Kotlin client is a page of code, checked against recorded answers |
| No `config validate` and no `prompts preview` | `doctor` checks the configuration, and the log of a stage shows what was said |
| `GET /jobs` has no filters | A client has all jobs of one person in a page or two |
| Ctrl-C while following leaves the review running | It runs in the daemon now. `jobs pause` stops it |

## Tests

- Auth, each route, SSE replay, a second daemon, a leftover file, clean end.
- S14 through the API, S15 for the command line, S16 with real Git, C10 by killing the daemon.
- All earlier end-to-end tests run through the daemon.

## Exit gate

S14 to S16 pass for the command line, and the daemon survives the end of the terminal.
