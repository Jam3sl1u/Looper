# 0009: Prompt and configuration trust

**Status:** accepted, 2026-12-23

## Decision

- **Trusted:** built-in defaults, user config, and the user's own per-repository config, stored in the user's config directory.
- **Untrusted:** everything in the reviewed repository, including `.reviewloop.yaml`, `CLAUDE.md`, `AGENTS.md` and `.claude/`.
- `.reviewloop.yaml` is read from the pinned **base** commit. It can only tighten policy or *propose* commands. A proposed command runs only after the user approves its exact text, and any change needs new approval.
- Agents do not load repository settings themselves. Conventions files are passed as labelled, size-limited, untrusted text.
- User prompts are kept word for word. Mandatory constraints and output rules are a separate block, placed after them.
- The effective config and prompts are hashed and stored when the job is created.

## Reasons

Reading from the base commit stops a branch from rewriting the rules it is reviewed under.

## Alternatives

- **Trusting repository config after one prompt:** later commits could change it silently.

## Consequences

First use of a repository needs a short approval step. Prompt separation reduces injection but does not prevent it; the enforced limits are the ones in [0006](0006-containment.md).
