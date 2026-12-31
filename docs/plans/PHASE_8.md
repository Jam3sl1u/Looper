# Phase 8 technical plan: JetBrains plugin

Tasks 8.1 to 8.3 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-8-jetbrains-plugin). Design: [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) section 15.

**Result:** the same as in VS Code, in PyCharm and other JetBrains IDEs.

## Shape

A Kotlin plugin with one tool window. Like the extension, it is only a client of the local API: it reads `daemon.json` and starts the daemon with a command from its settings.

| Part | File |
|---|---|
| API: requests, event stream, only the fields that are shown | `Api.kt`, `Model.kt` |
| What the tree and the notifications say | `View.kt` |
| Jobs in memory, kept up to date | `Reviews.kt` |
| Tool window, actions, dialogs, settings | `ReviewToolWindow.kt`, `Actions.kt`, `Dialogs.kt`, `ReviewSettings.kt` |

## Build

| # | Task | How |
|---|---|---|
| 8.1 | Client | HTTP client of Java and the JSON library of the platform. No dependencies of its own |
| 8.2 | Tool window | A tree as in VS Code. Double-click opens a question, a finding, a log or a diff. Actions in a toolbar |
| 8.3 | Package | Plugin ZIP, checked with the plugin verifier against the oldest and the newest supported version |

## Decisions

| Decision | Why |
|---|---|
| Built against PyCharm 2025.2.6.1, uses only the common platform | Runs in every JetBrains IDE from that version on |
| No generated client | About ten small classes. A test compares them with answers of the real daemon |
| Text of others never reaches a component that would read it as HTML | Swing shows a label as HTML when it starts with `<html>`, and notifications always do |
| Nothing starts in a project that is not trusted | As in VS Code |
| Gradle stays outside of `pnpm check`. CI has a job of its own | It downloads a whole IDE |

## Tests

- S15: the command line, the VS Code extension and the recorded answers for the plugin show the same job.
- Kotlin: client against a small server with the recorded answers, event stream, texts, hostile text.
- The plugin in a real PyCharm, if that can be done without a screen.

## Exit gate

The ZIP is installed and used in a named version of PyCharm, or marked as not verified.
