# 0003: State machine and outbox

**Status:** accepted, 2026-12-23

## Decision

A pure function `transition(job, event) -> {job, effects}` in `packages/core`. One SQLite transaction stores the new state, the event and the resulting outbox rows. Effects run only after commit and report back with another event.

External calls are **at most once per attempt**, not exactly once. A new try is a new attempt row, created only after the previous one is reconciled.

## Reasons

- Pure transitions can be tested exhaustively without processes or a database.
- A crash leaves either the old state or the new state with its event, never half.

## Alternatives

- **XState:** capable, but its persisted snapshots are its own format, and we need the state queryable in SQL.
- **Temporal and similar:** needs a server. Against the local-first goal.
- **Full event sourcing:** events are kept for history and SSE, but current state is stored directly, which avoids replay and event-upgrade work.

## Consequences

Every effect needs a defined reconciliation step. They are listed in the crash-point table in [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md#crash-points).
