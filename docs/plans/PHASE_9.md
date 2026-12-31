# Phase 9 technical plan: dashboard

Tasks 9.1 and 9.2 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-9-dashboard-optional). Sign-in: [decision 0008](../decisions/0008-daemon-and-local-api.md).

**Result:** `reviewloop dashboard` opens a page in the browser that shows every review live, and lets the user answer, decide, continue and apply.

## Sign-in

1. The command asks the daemon for a code, with the token. The code works once, within 60 seconds.
2. It opens `http://127.0.0.1:<port>/#code=<code>`. A browser does not send the part after `#`.
3. The page exchanges the code for a cookie (`HttpOnly`, `SameSite=Strict`) and a second secret, which it keeps in `sessionStorage`.
4. Every request needs both, also those that only read. The second one is a header.

Why both: a browser sends a cookie to every port of this machine, so another local server can see it, but it cannot see the `sessionStorage` of our page. A session ends with the daemon, or after 12 hours.

## Build

| # | Task | How |
|---|---|---|
| 9.1 | Session exchange | `dashboard-auth.ts` holds codes and sessions in memory, as hashes. The own `Origin` is allowed only with a session, never with the token |
| 9.2 | Shared parts | The list of jobs that stays up to date, and the names of states, approvals and remedies, move from the extension to `packages/api-client` |
| 9.3 | Pages | One page: jobs on the left, one job on the right with questions, approvals, findings, checks, changes and history |

## Decisions

| Decision | Why |
|---|---|
| Preact and one style sheet, bundled with esbuild | Components like in React, in 10 KB. Tailwind would add a build step for one page |
| The daemon serves three files that were built before | No second server, no other port, no CDN |
| `Content-Security-Policy` allows only these files | Text of a model could do nothing even if it became HTML |
| No starting of reviews, no settings | Both need a path or a file. The command line and the editors have them |
| Colors follow the system | Both themes without a switch |

## Tests

- Daemon: a code works once and in time, requests with only one of the two secrets, other origins, the token from a page.
- Playwright with a real daemon and scripted agents: live updates, reconnect, a question, applying, errors, hostile text, keyboard, both themes, accessibility with axe.

## Exit gate

UI and reconnect tests pass, and the dashboard imports no engine code.
