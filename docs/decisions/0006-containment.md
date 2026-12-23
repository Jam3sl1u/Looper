# 0006: Containment

**Status:** accepted, 2026-12-23. macOS details depend on R3 and R6.

## Decision

| Process | Capability limit | OS limit |
|---|---|---|
| Codex reviewer | Read-only mode, approvals `never`, web search and MCP off | Codex's own sandbox. Not wrapped again |
| Claude planner | `Read`, `Glob`, `Grep` | Outer sandbox: worktree read-only |
| Claude implementer | Adds `Edit`, `Write` | Outer sandbox: writes only to the worktree |
| Setup and checks | Approved commands only | Sandbox: no network by default, no write to shared Git data |

- **No Claude stage has a shell.** The engine runs all commands.
- A deny-by-default `PreToolUse` hook checks each path after resolving symlinks.
- `SandboxRunner` in `packages/security` is our interface. `@anthropic-ai/sandbox-runtime` is the first implementation.
- If the sandbox is unavailable, the stage does not run. There is no unsandboxed fallback.

## Reasons

- Claude's own sandbox does not cover Read, Edit and Write, and its docs say it is not a security boundary. Removing the shell and wrapping the process covers both.
- Nested Seatbelt is expected to fail, which rules out wrapping Codex on macOS.

## Alternatives

- **Docker for everything:** stronger, but provider logins in Keychain are unreachable, macOS toolchains do not exist inside, and it requires Docker. Kept as a future `SandboxRunner` for checks.
- **Giving the implementer a sandboxed shell:** quicker feedback, much larger attack surface. Can be revisited as an opt-in.

## Consequences

- Codex can read files outside the worktree. This is the largest remaining gap; see [SECURITY.md](../SECURITY.md#residual-risks).
- `sandbox-runtime` is pre-1.0. We pin it and keep our own escape tests.
- If R3 fails, the implementer falls back to the hook alone, and that weaker mode requires the user's explicit approval.
