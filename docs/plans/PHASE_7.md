# Phase 7 technical plan: VS Code and Cursor extension

Tasks 7.1 to 7.3 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-7-vs-code-and-cursor-extension). Design: [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) section 15.

**Result:** start a review, follow it, answer questions, look at changes and apply the result without leaving the editor.

## Shape

The extension is only a client. It reads `daemon.json`, talks to the local API with `packages/api-client`, and keeps no state of its own. If nothing answers, it runs `reviewloop daemon start`.

**No web page inside the editor.** Everything uses parts that VS Code has: a tree, pickers, message boxes, its diff view and read-only text documents. They show text as text, so a hostile finding cannot become a script or a link.

## Build

| # | Task | How |
|---|---|---|
| 7.1 | Connection, commands, status bar | One event stream for all jobs. An event loads its job again. The status bar says how many reviews run or need you |
| 7.2 | Tree | Job, then questions, approvals, findings, checks, changed files. Clicking opens the question, the place in the code or the diff |
| 7.2 | Start | Asks for the base branch, shows each notice in a modal box, and starts |
| 7.2 | Notifications | One for each change to a state that needs you, with a button |
| 7.3 | Package | One bundled file, packed as `.vsix` |

| Part | File |
|---|---|
| What the tree, status bar and notifications say. No VS Code in it | `src/view.ts` |
| Jobs in memory, kept up to date | `src/jobs.ts` |
| Commands | `src/commands.ts` |
| Everything together | `src/extension.ts` |

## Decisions

| Decision | Why |
|---|---|
| Findings open in the content that was reviewed, read-only, not in your file | The line is always right, also if you changed your file since |
| Off in untrusted workspaces, and `reviewloop.command` can only be set by the user, not by a workspace | Otherwise a repository could choose a program to run |
| Runs where the repository is (`extensionKind: workspace`). Remote workspaces are not tested | The daemon is on that machine |
| `esbuild` and `@vscode/vsce` as development tools | An extension has to be one package without `node_modules` |

## Tests

- `view.ts`: what each state shows, hostile text, long lists.
- The rest against a real daemon with scripted agents and a stand-in for the VS Code API.
- In a real VS Code, if it can be downloaded: it starts, shows a job, opens a diff.

## Exit gate

The `.vsix` is installed and used in a named version of VS Code, or marked as not verified. Cursor needs the user.
