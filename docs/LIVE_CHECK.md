# Live check

What only you can test, because it needs your Mac and your logins. **Steps 2 to 5 use your Codex and Claude plans.** Do them in order, and stop at the first one that fails.

| # | Step | Expected | Result, date, versions |
|---|---|---|---|
| 1 | `pnpm reviewloop doctor` | Everything is `ok` | |
| 2 | `REVIEWLOOP_LIVE=1 pnpm test:live` | Four small runs, one for each role | |
| 3 | A review of a small branch with a bug you know, in a repository with tests | It ends ready, or says why not. A notification appears | |
| 4 | Close the terminal during a review, then `jobs list` | The review went on | |
| 5 | `jobs diff`, read it, then `jobs apply` | Your branch has the fix. Nothing was pushed | |
| 6 | `pnpm reviewloop dashboard` | The same job in the browser | |
| 7 | The VS Code extension, then the JetBrains plugin | The same job in both. In PyCharm, also answer a question and apply a result | |
| 8 | `pnpm reviewloop daemon install`, then log out and in | `daemon status` says that it runs | |

A small start for step 3 is the `quick` profile:

```bash
pnpm reviewloop start --repo /path/to/repository --source my-branch --base main --profile quick
```

## ReviewLoop reviews itself

After step 5. Say in `~/.config/reviewloop/config.yaml` how to check this repository. `pnpm test` starts sandboxes of its own, which does not work inside a sandbox, so use the checks that need none:

```yaml
version: 1
setup:
  - { name: install, argv: [pnpm, install, --frozen-lockfile], network: true }
checks:
  - { name: build, argv: [pnpm, build] }
  - { name: lint, argv: [pnpm, lint] }
```

Then review one phase, not all of them, because a large change is slow and costs more:

```bash
pnpm reviewloop start --source claude/phase-10-release --base claude/phase-9-dashboard
```
