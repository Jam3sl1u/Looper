# 0005: Authentication and billing guard

**Status:** accepted by the user, 2026-12-23. Personal use only.

## Context

Anthropic's pages say Agent SDK usage currently draws from plan limits, that limits assume ordinary individual use, and that developers of products should use API keys and may not offer Claude.ai login. None of them addresses a personal tool explicitly. Quotes and sources are in [PROVIDER_CAPABILITIES.md](../research/PROVIDER_CAPABILITIES.md#policy).

## Decision

1. Use logins the user already made with each provider's own CLI. ReviewLoop never offers a login, and never reads, copies or stores provider credentials.
2. Default `billingMode` is `subscription` for both providers. `apiKey` is a separate explicit opt-in in user config, never set by a repository, a job flag or a fallback.
3. In `subscription` mode, before **every** provider attempt:
   - build the child environment from an allowlist, so key, token and cloud-provider variables are absent;
   - require Codex status to be the ChatGPT login and Claude `authMethod` to be the subscription value;
   - only after that check, pass Codex `forced_login_method="chatgpt"`.
4. Stop on a mismatch with `AUTH_MODE_MISMATCH`, on Claude paid overage with `PAID_OVERAGE_DETECTED`, and on a different serving model with `MODEL_SUBSTITUTED`. Each needs a user decision.
5. Never set `fallbackModel`.

## Reasons

- `codex login status` does not notice `CODEX_API_KEY`, so scrubbing is required as well as checking.
- `forced_login_method` printed "Logging out" when an API key was active. Used first, it could destroy a login the user wants.

## Alternatives

- **API keys only:** clearest policy fit, but metered. Not chosen by the user.
- **Copying credentials into a private directory:** rejected. It means handling provider tokens.

## Consequences

Policy may change, and Anthropic may enforce its terms without notice. The adapter boundary keeps `apiKey` mode a config change. **Sharing ReviewLoop with anyone else reopens this decision.**

Overage is only visible once a run reports it, so a small paid amount may be used before the stop. Users who want a hard guarantee should disable overage in their Claude account.
