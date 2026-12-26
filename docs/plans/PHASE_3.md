# Phase 3 technical plan: provider integration

Detail for tasks 3.1 to 3.7 of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md#phase-3-provider-integration). The design it implements is [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) sections 4 and 11, [SECURITY.md](../SECURITY.md), and ADRs [0004](../decisions/0004-provider-adapters.md), [0005](../decisions/0005-auth-and-billing-guard.md) and [0006](../decisions/0006-containment.md).

**Result:** the engine of Phase 2 can call the real Codex and Claude SDKs, contained and guarded against unexpected billing. `reviewloop doctor` says whether this machine is ready. There is still no real Git or check runner (Phase 4), so it cannot review a branch yet.

Contents: [1 Scope](#1-scope) · [2 What was tested](#2-what-was-tested) · [3 Design corrections](#3-corrections-to-the-design) · [4 Packages](#4-packages) · [5 Security base](#5-security-base-31) · [6 Sandbox](#6-sandbox-32) · [7 Billing guard](#7-billing-guard-33) · [8 Codex](#8-codex-adapter-34) · [9 Claude](#9-claude-adapter-35) · [10 Doctor](#10-doctor-36) · [11 Tests](#11-tests) · [12 Commits](#12-branches-commits-and-progress) · [13 Exit gate](#13-exit-gate) · [14 Risks](#14-risks)

## 1. Scope

| In | Out, and where it goes |
|---|---|
| Environment allowlist, redaction, path policy, supervised processes | Git's own environment and checks' environment (4.1, 4.3) use these parts |
| Sandbox runner on Seatbelt and bubblewrap, with escape tests | Running setup and check commands in it (4.3) |
| Codex and Claude adapters behind the Phase 2 port | Automatic retry and waiting for a limit to reset (5.4) |
| Billing guard, `ALLOW_OVERAGE` | `CHANGE_MODEL`: refused with "start a new job with that model" (see P10) |
| `reviewloop doctor` | Every other command (4.4, 5.1, 6.6) |
| Opt-in live smoke test, run by the user | Running it here: this container has no login of the user |

**Needs from Phase 2:** the provider port, the engine's agent stage and the fake provider (its commits 6 to 12). Building starts when Phase 2 is finished.

## 2. What was tested

On 2026-12-24, Linux x64, with the pinned SDKs. The real provider programs ran against a **local mock server with a dummy key**. No model was called and no login was used.

| Item | Result |
|---|---|
| R4 | `Read`, `Glob`, `Grep`, `Edit` and `Write` exist. The structured-output tool is named `StructuredOutput` and passes through the `PreToolUse` hook |
| R5 | `permissionMode: 'plan'` works together with `outputFormat` |
| R6 | A Codex permission profile **does** deny reads outside the repository. Result below |
| R8, in part | `codex exec` works through a launcher. The Keychain part needs a Mac |
| R3, in part | The Claude program runs inside bubblewrap. Seatbelt and Keychain need a Mac |

**R6 in detail.** The model asked to print a file outside the repository, print one inside, and write one inside:

| Codex settings | Outside file | Inside file | Write |
|---|---|---|---|
| Profile below, no `sandboxMode` | **No such file** | Read | Refused |
| Same profile, plus `sandboxMode: 'read-only'` | **Read** | Read | Refused |

So `sandboxMode`, which the design prescribes, silently switches the stricter profile off. We must not set it.

Other facts the adapters depend on:

- The SDK first runs `<codex> exec --help` to look for an `--effort` flag, so the launcher must pass that through.
- The SDK's `config` option breaks keys such as `:minimal`. `configOverrides`, which takes raw text, works.
- The profile must allow reading Codex's own program directory, because Codex starts itself again inside the sandbox.
- Claude reports API failures as an assistant message with a typed `error`, then a result, and then the iterator **throws**. The typed message must be kept, or only a sentence is left.
- An answer that Claude Code makes up itself has the model `<synthetic>`.
- With an empty environment, the Claude program here still reports a login (`authMethod: "oauth_token"`). It belongs to the hosting session.

## 3. Corrections to the design

Each is applied to the design documents in the commit that implements it.

| # | Current text | Correction | Why |
|---|---|---|---|
| P1 | Codex runs with `sandboxMode: 'read-only'` | A permission profile and no `sandboxMode` | Section 2. Closes residual risk 1 on Linux; macOS is confirmed by CI |
| P2 | The launcher only adds two flags | One launcher for both providers. It waits for release, owns the process group, and stops it when the engine disappears | The SDK hides the process ID, and killing only the direct child leaves grandchildren |
| P3 | `modelUsage` key other than the requested model means substitution | Judge the `model` of the main conversation's messages. Extra `modelUsage` keys are recorded as usage and as a warning | Claude Code may use small helper models |
| P4 | Schemas are sent as generated | Codex gets a reduced schema; dropped limits move into the description. Zod still enforces everything | OpenAI's strict mode accepts only part of JSON Schema (R7) |
| P5 | Agent messages are not stored | Stored as one redacted, size-limited artifact per attempt | Redaction exists now |
| P6 | `AUTH_AMBIGUOUS` has no trigger in a provider error | Health with `login: 'AMBIGUOUS'` gives `AUTH_AMBIGUOUS` | Any login we do not recognize must stop the job |
| P7 | Claude's sandbox writes only to the worktree | Also to Claude's own config directory | It stores refreshed logins there. The path hook still keeps the *agent* out |
| P8 | Default tests cannot start a provider because `REVIEWLOOP_LIVE` is unset | The test setup sets `REVIEWLOOP_NO_PROVIDERS=1`; finding the bundled program then fails | A block that must be lifted is safer than one that must be set |
| P9 | Two test levels: stand-in and live | Add **contract tests**: the real programs against a local mock server | Shows that flags, profile, hook and sandbox really work, for free, on macOS too |
| P10 | `CHANGE_MODEL` resumes the same job | Refused, with the command for a new job | A job's configuration is frozen, and the gate ties every result to its hash. One job with two configurations could not become ready honestly |

## 4. Packages

New: `packages/security`, `packages/provider-codex`, `packages/provider-claude`, `packages/runtime`, `apps/cli`.

```text
packages/security/src/
  env.ts           child environments from an allowlist
  redact.ts        secrets out of text
  paths.ts         is this path inside that root, after symlinks
  launcher.ts      the program that starts every provider (compiled to dist/launcher.js)
  supervise.ts     the engine's side of the launcher
  sandbox/         runner.ts (interface), srt.ts, quote.ts, probe.ts (escape attempt)
packages/provider-codex/src/    adapter, settings, schema, events, errors, health, program
packages/provider-claude/src/   adapter, settings, tool-policy, events, errors, health, program
packages/core/src/billing.ts    the guard, pure
packages/runtime/src/           providers.ts, doctor/{checks,run}.ts
apps/cli/src/                   main.ts, commands/doctor.ts, output.ts
tests/contract/                 mock-openai, mock-anthropic, *.contract.test.ts
tests/live/smoke.live.test.ts
```

New dependencies, exact versions: `@openai/codex-sdk` 0.180.0, `@anthropic-ai/claude-agent-sdk` 0.3.357, `@anthropic-ai/sandbox-runtime` 0.0.84. `.dependency-cruiser.cjs` also restricts the sandbox package to `packages/security`, and checks `apps`.

`security` may import only `contracts`, so the adapters receive its functions; `core` gets redaction through a small port, `Redactor`.

## 5. Security base (3.1)

### 5.1 Environment

`childEnv(source, {allow, set})` starts empty and copies only listed names.

| Set | Names |
|---|---|
| Base | `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_*`, `TMPDIR`, `TERM=dumb` |
| Network | `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` in both cases, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS` |
| Codex | `CODEX_HOME`; `CODEX_API_KEY` only in `apiKey` mode |
| Claude | `CLAUDE_CONFIG_DIR`; `ANTHROPIC_API_KEY` only in `apiKey` mode |

`billingVariables(source)` lists the *names* of set variables that would change billing or the endpoint (`ANTHROPIC_*`, `OPENAI_*`, `CODEX_API_KEY`, `CLAUDE_CODE_USE_*`, `CLAUDE_CODE_OAUTH_TOKEN`), for `doctor`.

### 5.2 Redaction

`createRedactor(secrets)` returns `redact(text)`. It replaces known token formats (OpenAI, Anthropic, GitHub, GitLab, AWS, Google, Slack, Stripe, npm, JWT), private key blocks, `Authorization` headers, passwords in URLs, and exact values of environment variables whose names look secret (8 characters or more). The replacement is `[redacted:<kind>]`. Input is cut before matching, and every pattern is linear, so hostile text cannot stall it.

### 5.3 Paths

`resolveInside(root, path)` returns the real path or a refusal. It resolves symlinks of the deepest existing parent, so a new file below a linked directory is caught. It refuses anything outside the root, and `.git` at any depth and in any letter case (macOS ignores case). Globs are refused when they are absolute or contain `..`.

### 5.4 Supervised processes

```mermaid
sequenceDiagram
    participant A as Adapter
    participant S as Gate socket (engine)
    participant L as Launcher
    participant P as Provider program
    A->>L: SDK starts the launcher
    L->>S: token, pid
    S->>S: read process start time, onSpawn stores the attempt as RUNNING
    S-->>L: go
    L->>P: start in a new process group
    P-->>A: output, unchanged
    Note over L,S: The connection stays open. If it closes, the launcher stops the group.
```

- The socket is private (mode 0700 directory, random token). Its address reaches the launcher through environment variables that the launcher removes before starting the program.
- No `go` within 10 seconds, or a closed socket: exit without starting anything (C1).
- Stop: SIGTERM to the group, SIGKILL after 5 seconds. The launcher exits with the program's code.
- `processStartTime(pid)` reads `/proc/<pid>/stat` on Linux and `ps -o lstart=` on macOS.

**Tests:** nothing outside the list survives; each token format; a 1 MB hostile string stays fast; `..`, absolute, symlink, linked parent, `.GIT`; property test that no accepted path resolves outside; launcher does not start before release, does not start after the engine is killed, and stops grandchildren that ignore SIGTERM.

## 6. Sandbox (3.2)

```ts
interface SandboxRunner {
  readonly name: string; // 'seatbelt' or 'bubblewrap'
  check(): Promise<SandboxStatus>; // missing pieces, each with a remedy
  wrap(command: SandboxCommand): Promise<WrappedCommand>; // argv, env and release()
}
interface SandboxCommand {
  argv: readonly string[]; cwd: string; env: Record<string, string>;
  read: { deny: readonly string[]; allow: readonly string[] };
  write: { allow: readonly string[]; deny: readonly string[] };
  hosts: readonly string[]; // empty means no network
}
```

- The library takes a shell string, so `quote.ts` quotes our argument arrays. A property test sends random arguments through a real `/bin/sh` and compares.
- The library is one object per process. The runner initializes it once with no network, then gives each command its own allow list under a random 128-bit ID, removed when the command ends.
- If `check()` fails, `wrap()` throws `SANDBOX_UNAVAILABLE`. Nothing runs without the sandbox.
- `probeSandbox()` tries to write outside, read a decoy secret and open a connection. `doctor` uses it, and it is also the first test.

| Command | Read | Write | Hosts |
|---|---|---|---|
| Claude planner | Home denied, except worktree, Claude's config and program | Claude's config, private temp | `api.anthropic.com`, `platform.claude.com`, `claude.ai` |
| Claude implementer | Same | Also the worktree, except `.git` | Same |

**Tests** on Linux and macOS CI: write outside, through a symlink and into `.git`; read a decoy; network with and without the proxy; a background process ends with its command; the sandbox is missing.

## 7. Billing guard (3.3)

Pure, in `core`, so that both adapters and the engine use one rule:

| Situation | Result |
|---|---|
| Not logged in | `NOT_AUTHENTICATED` |
| Login not recognized | `AUTH_AMBIGUOUS` |
| Login differs from the configured mode, either way | `AUTH_MODE_MISMATCH` |
| Model not offered | `MODEL_UNAVAILABLE` |
| Effort not offered | `EFFORT_UNSUPPORTED` |
| Provider cannot list models | Continue, with a warning |
| A run reports paid overage and the user did not allow it | Abort at once, `PAID_OVERAGE_DETECTED` |
| Another model answered | Abort at once, `MODEL_SUBSTITUTED` |

The engine checks health in `AUTHENTICATING` and again before **every** agent attempt.

`ALLOW_OVERAGE` stores an approval of kind `PAID_OVERAGE` for this job only. Later attempts pass `allowPaidOverage` to the adapter. No configuration, flag or repository file can set it.

## 8. Codex adapter (3.4)

```text
codex exec --ignore-user-config --ignore-rules --experimental-json
  -c project_doc_max_bytes=0
  -c default_permissions="reviewloop"
  -c permissions.reviewloop.filesystem={":minimal"="read", ":workspace_roots"={"."="read"}, "<program>"="read"}
  -c permissions.reviewloop.network={enabled=false}
  -c forced_login_method="chatgpt"        (subscription only, after the health check)
  --model <id> --effort <level> --cd <worktree> --output-schema <file>
```

- **Shared Git data.** A worktree's Git directory lies in the user's repository. It is added read-only, so that `git diff` works for the reviewer. The user's working files there are not.
- **Only read-only.** A request for `workspace-write` is refused with `CAPABILITY_MISSING`.
- **Health:** `codex login status` must match one known line exactly. `codex debug models` gives models and efforts. Both run with the clean environment and the health timeout.
- **System prompt.** The SDK has no field for it, so prompt and task are sent as two labelled parts of one text.
- **Repair:** `resumeThread` with the error list and the same settings.

| Event | Becomes |
|---|---|
| `thread.started` | `session` |
| `item.completed`: message | `message`; the last one is the answer |
| `item.completed`: command, web search, MCP | `tool`, with the command shortened. Its output is not kept |
| `turn.completed` | `usage` |
| `turn.failed`, `error`, exit code | An error, classified below |

Codex reports errors as text only. `errors.ts` maps known codes and phrases to `RATE_LIMITED`, `MODEL_UNAVAILABLE`, `NOT_AUTHENTICATED` or `TRANSIENT`. Anything else is `PROVIDER_ERROR`, which stops the job and shows the redacted text. A reset time is never guessed.

## 9. Claude adapter (3.5)

- Settings as in section 11 of the design. The planner uses `plan` (R5). `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.
- `spawnClaudeCodeProcess` wraps the program in the sandbox and starts it through the launcher.
- **Tool policy hook.** Deny by default. `Read`, `Edit`, `Write`, and the `path` of `Glob` and `Grep` go through `resolveInside`; `StructuredOutput` is allowed; everything else is denied and reported. If the hook throws, the call is denied.
- **After the first message**, the `init` data must show exactly the expected tools, no MCP server, no plugin, and an API key source that fits the billing mode. Otherwise abort with `POLICY_VIOLATION`.
- **Health:** `claude auth status`, plus `accountInfo()` and `supportedModels()`, none of which calls a model. Only `authMethod: "claude.ai"` with `apiProvider: "firstParty"` counts as a subscription. That value is still assumed (R2). If it is wrong, the job stops with the value shown, so the mistake is safe.

| Signal | Becomes |
|---|---|
| `error: rate_limit`, or a rate limit event with `rejected` | `RATE_LIMITED`, with `resetsAt` |
| `authentication_failed`, `oauth_org_not_allowed` | `NOT_AUTHENTICATED` |
| `model_not_found` | `MODEL_UNAVAILABLE` |
| `billing_error`, `isUsingOverage`, `overageInUse` | `PAID_OVERAGE_DETECTED` |
| `overloaded`, `server_error` | `TRANSIENT` |
| `model_refusal_no_fallback` | `PROVIDER_REFUSED` |
| `model_refusal_fallback`, or another model in a main message | `MODEL_SUBSTITUTED` |
| `error_max_structured_output_retries` | `INVALID_AGENT_OUTPUT` |

A session is kept on disk only because a repair resumes it.

## 10. Doctor (3.6)

`reviewloop doctor [--json]`, exit code 0 or 7. It makes no model call.

| Check | Fails when |
|---|---|
| Platform, Node, Git | Unsupported or too old |
| Configuration | A file or prompt is invalid |
| Data directory | Not private, or not writable |
| Sandbox | The program is missing, or an escape attempt succeeds |
| Codex, Claude | Not installed, wrong login, or a model or effort of the active profile is missing |
| Environment | Warning only: names of variables that ReviewLoop removes |

Every failure has a remedy. Output passes through redaction and never contains an email, organization or token.

## 11. Tests

| Level | Runs | Provider program | Command |
|---|---|---|---|
| Unit and integration | Always | Scripted stand-in that speaks the same protocol | `pnpm test` |
| Contract | CI on Linux and macOS, and locally on request | **Real**, against a local mock server with a dummy key | `pnpm test:contract` |
| Live | Only by the user, `REVIEWLOOP_LIVE=1` | Real, real account | `pnpm test:live` |

A contract test always sets the dummy key **and** the local address, so a login found on the machine cannot be used.

- **Stand-ins** cover: normal run, malformed line, wrong JSON, crash, hang, abort, each error, output flood, substituted model, overage.
- **Contract:** the table of section 2, as tests; Claude inside the sandbox; both real schemas arrive at the server; no process is left after an abort.
- **S08** (`tests/e2e/s08-provider-failures.test.ts`): the whole engine with both real adapters and stand-in programs. Each failure ends in the right state and reason, with no second provider or model tried. Also S02 once, end to end.
- **Live smoke:** one minimal structured call per role in a temporary repository. It prints login mode, requested and served model, effort and usage. It asks before it starts, because it uses plan quota.

## 12. Branches, commits and progress

- This plan is committed and pushed on `claude/vigilant-feynman-3j9l8b`, before any Phase 3 code.
- Phase 2 is finished first, on its own branch and pull request.
- Building happens on **`claude/phase-3-provider-integration`**, which contains Phase 2 and this plan. Its pull request targets the Phase 2 branch, so that it shows only Phase 3. Merge Phase 2 first.
- `pnpm check` passes on every commit. Each is pushed when made, and records the previous commit's hash and result in `docs/PROGRESS.md`.

| # | Task | Commit |
|---|---|---|
| 0 | Plan | `docs: add the Phase 3 technical plan` |
| 1 | 3.1 | `feat(security): build child environments and redact secrets` |
| 2 | 3.1 | `feat(security): confine paths to a root` |
| 3 | 3.1 | `feat(security): supervise provider processes` |
| 4 | 3.2 | `feat(security): contain child processes` |
| 5 | 3.3 | `feat(core): block unapproved billing and model changes` |
| 6 | 3.3 | `feat(core): store redacted agent transcripts` |
| 7 | 3.4 | `feat(codex): check login, models and settings` |
| 8 | 3.4 | `feat(codex): integrate the Codex SDK` |
| 9 | 3.5 | `feat(claude): restrict tools and paths` |
| 10 | 3.5 | `feat(claude): integrate the Claude Agent SDK` |
| 11 | 3.4, 3.5 | `test(contract): run the real provider programs against a mock server` |
| 12 | 3.6 | `feat(cli): diagnose providers and environment` |
| 13 | 3.7 | `test(e2e): verify provider failures through the engine` |
| 14 | 3.7 | `test(live): add opt-in provider smoke tests` |
| 15 | Gate | `docs: record Phase 3 results` |

## 13. Exit gate

1. From a fresh clone on Linux, `pnpm install --frozen-lockfile && pnpm check` passes without network, login or provider program.
2. CI passes on Linux and macOS, including contract and sandbox tests. What did not run on macOS is named in PROGRESS.
3. No failure in S08 leads to another model, provider or billing mode, or to `READY_TO_MERGE`.
4. Break the code on purpose: set `sandboxMode`, allow an unknown tool, skip the start handshake, ignore overage, pass the whole environment. A test must catch each one.
5. R1 to R9 are each closed or carried forward by name.
6. The user has run `pnpm test:live`, or PROGRESS says that live integration is **unproven**.

Work then stops for the go-ahead on Phase 4.

## 14. Risks

| Risk | Response |
|---|---|
| The Codex profile behaves differently on macOS | Contract test on macOS CI. If it fails there, residual risk 1 stays for macOS and `doctor` says so |
| Claude cannot reach its Keychain login inside Seatbelt (R3) | Only the user's Mac can show it. If it fails, the job stops; the weaker mode stays a separate decision for the user |
| An SDK update changes flags or events | Exact pins. Contract tests run on every upgrade |
| Provider programs add several hundred MB to an install | Accepted: the SDKs need them. CI time is recorded in PROGRESS |
| Error phrases of Codex change | Unknown text stops the job. It never retries and never counts as success |
| The mock server is kinder than the real one, above all about schemas (R7) | The live smoke test sends all three real schemas |
