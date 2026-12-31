# 0008: Daemon and local API

**Status:** accepted, 2026-12-23

## Decision

- Fastify on `127.0.0.1` with a random port. `daemon.json` (`0600`) holds the port, pid and a random 256-bit token.
- Every route except a minimal health check needs `Authorization: Bearer`. Requests with an unknown `Host` are rejected. Requests with an `Origin` are rejected unless it is the dashboard's own.
- Events use SSE, read with `fetch` rather than `EventSource`, so the token stays in a header.
- The dashboard exchanges a single-use code, passed in the URL fragment and valid for 60 seconds, for an `HttpOnly`, `SameSite=Strict` cookie plus a CSRF token. Every request of the page needs both, also those that only read, because cookies are shared by all ports of a machine.

## Reasons

Any website the user visits can send requests to localhost. The token stops them, and the `Host` check stops DNS rebinding.

## Alternatives

- **Unix socket:** file permissions replace the token, but browsers cannot use it.
- **WebSocket:** two-way, which we do not need. SSE has standard replay through `Last-Event-ID`.

## Consequences

Another process running as the same user can read the token. That is outside the protection offered and is documented.
