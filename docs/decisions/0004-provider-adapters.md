# 0004: Provider adapters

**Status:** accepted, 2026-12-23. Launcher details depend on R8.

## Decision

- One `ProviderAdapter` port in `core`, implemented by `provider-codex`, `provider-claude` and `provider-fake`, using the official SDKs.
- Each stage attempt starts a **fresh session**. Resume is used only within an attempt, to repair malformed output.
- Codex runs through a small launcher passed as `codexPathOverride`. It adds `--ignore-user-config` and `--ignore-rules`, which the SDK does not expose, and otherwise passes arguments through.
- Default tests can only build `provider-fake`. Real adapters require `REVIEWLOOP_LIVE=1`.

## Reasons

- Fresh sessions keep reviews independent and recovery simple: the durable record is ours, not a provider transcript.
- Without the launcher, a user's Codex config could add MCP servers or relax settings for a review.
- The live gate is needed because the Claude binary can find a login even with a scrubbed environment (observed in this container).

## Alternatives

- **Spawning the CLIs directly:** full flag control, but gives up the SDK types and the spec asks for the SDKs.
- **Codex app-server:** richer (approvals, models), but marked experimental.
- **Resuming sessions across stages:** saves tokens, but anchors the reviewer on its earlier reasoning.

## Consequences

Prompts must carry all needed context. If a future SDK exposes those flags, the launcher goes away. If the user stores Codex credentials in a non-default place, `doctor` must detect it, because the config naming that place is ignored.
