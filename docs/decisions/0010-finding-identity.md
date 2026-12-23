# 0010: Finding identity

**Status:** accepted, 2026-12-23

## Decision

The engine assigns finding IDs. A reviewer's own IDs are stored as notes only. Follow-up reviewers receive open findings with our IDs and report a status for each. Reported findings are matched in this order:

1. A valid ID the reviewer refers to.
2. The same fingerprint.
3. A similarity score at or above 0.85.
4. From 0.60 up to 0.85: a **separate** finding, linked as `POSSIBLE_DUPLICATE`.
5. Otherwise a new finding.

A finding the reviewer does not mention stays open.

## Reasons

Merging two distinct issues hides a defect. Keeping a duplicate costs only some attention. Uncertain cases therefore stay separate and visible.

## Alternatives

- **Model-based matching:** another call, and it lets a model hide a finding.
- **Location only:** breaks as soon as code moves.

## Consequences

The thresholds are first guesses. Phase 5 tunes them on fixtures, and they are configurable.
