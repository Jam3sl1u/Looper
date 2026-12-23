# 0002: SQLite driver

**Status:** accepted, 2026-12-23

## Decision

`better-sqlite3` 13, WAL mode, `foreign_keys=ON`, `synchronous=FULL`, `busy_timeout=5000`. Hand-written SQL migrations and thin typed repositories. No ORM.

## Reasons

- Its synchronous API makes a transaction one uninterrupted block. No `await` can slip between a state change and its event.
- Tested here on Node 22.24.
- `synchronous=FULL` costs little at this write rate and protects committed state on power loss.

## Alternatives

- **`node:sqlite`:** no native module, but still prints an experimental warning on Node 22. The repositories hide the driver, so switching later is contained.
- **Drizzle or Prisma:** adds a layer over partial indexes and `CHECK` constraints that we want to write directly.

## Consequences

A native module needs a prebuilt binary or a compiler. `doctor` verifies that it loads. Large outputs go to the artifact store, not the database.
