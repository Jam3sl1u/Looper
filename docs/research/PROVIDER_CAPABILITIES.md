# Provider capabilities

Research record for Phase 0. All checks were made on **2026-12-23** (UTC) on Linux x64.

Labels used throughout:

| Label | Meaning |
|---|---|
| **Tested** | Run in a scratch directory with the published package |
| **Read** | Read in the published types, source, binary or an official page |
| **Secondhand** | From a search summary of official pages; the page itself was not read |
| **Assumed** | Design depends on it, not confirmed. Must be checked before the phase named |

No live model call was made. No integration with a real provider is proven.

## 1. Packages

| Package | Version | Node | Notes | Label |
|---|---|---|---|---|
| `@openai/codex-sdk` | 0.180.0 | >=18 | Depends on `@openai/codex` at the same version, which ships per-platform binaries | Read |
| `@anthropic-ai/claude-agent-sdk` | 0.3.357 | >=18.14 | Peers: `zod ^4`, `@anthropic-ai/sdk >=0.93`, `@modelcontextprotocol/sdk ^1.29`. Per-platform binaries, Claude Code 2.1.357 | Read |
| `@anthropic-ai/sandbox-runtime` | 0.0.84 | >=22.12 | Pre-1.0. Seatbelt on macOS, bubblewrap on Linux | Read |
| `better-sqlite3` | 13.2.0 | >=22 | Loads and runs SQLite 3.54.1 on Node 22.24 | Tested |
| `typescript` | 7.1.2 latest, 6.0.3 chosen | | `typescript-eslint` 8.77.0 requires `<6.1.0` | Read |

Both SDKs ship frequently (new versions appeared on the day of this research). Pin exact versions and upgrade deliberately.

## 2. Models and effort

| Role | Requested label | Identifier | Medium / High supported | Label |
|---|---|---|---|---|
| Initial and final review | GPT-6.2 Sol | `gpt-6.2-sol` | Yes / Yes | Read: catalog embedded in Codex 0.180.0 |
| Follow-up review | GPT-6.1 Terra | `gpt-6.1-terra` | Yes / Yes | Read: same catalog |
| Planning | Claude Opus 5.5 | `claude-opus-5-5` | Yes / Yes | Read: bundled Claude API reference |
| Implementation | Claude Sonnet 5.5 | `claude-sonnet-5-5` | Yes / Yes | Read: bundled Claude API reference |

- **Always send effort explicitly.** The Codex catalog default for both models is `low`, not `medium`.
- Newer models exist (GPT-6.3 Astra, Claude Opus 5.6, Claude Sonnet 5.6). The spec names its models, so they stay as requested. Changing them is a profile edit.
- **Unresolved:** whether the user's own accounts can use these models.

## 3. Capability matrix

| Capability | Codex SDK | Claude Agent SDK |
|---|---|---|
| Transport | Spawns `codex exec --experimental-json`, JSONL over stdio | Spawns the Claude Code binary; async generator of messages |
| Structured output | `outputSchema` per turn, plain JSON object | `outputFormat: {type: 'json_schema'}`; result in `structured_output`; subtype `error_max_structured_output_retries` |
| Streaming | `runStreamed()` events | Message stream |
| Resume | `resumeThread(id)` | `resume`, `sessionId`, `forkSession` |
| Cancel | `AbortSignal`, which kills the child | `abortController`, `interrupt()` |
| Approval callback | **None** | `canUseTool`, `PreToolUse` hooks |
| Read-only | `sandboxMode: 'read-only'` | Restrict `tools`; `permissionMode: 'plan'` |
| Model list | Not in SDK. CLI: `codex debug models` | `supportedModels()` |
| Auth status | Not in SDK. CLI: `codex login status` | `accountInfo()`; CLI: `claude auth status` (JSON) |
| Model that served the run | **Not reported** in SDK events | Keys of `modelUsage` on the result |
| Usage | Token counts on `turn.completed` | `usage`, `modelUsage`, estimated cost |
| Rate limits | Error text only; codes such as `usage_limit_reached` exist in the binary | Typed `SDKRateLimitEvent` with `resetsAt`, `isUsingOverage` |
| Custom process spawn | `codexPathOverride` | `spawnClaudeCodeProcess`, `pathToClaudeCodeExecutable` |
| Environment | `env` replaces the inherited environment | `env` **replaces** the inherited environment |

Label: Read (types and source), except the two CLI status commands and `codex debug models`, which were Tested.

### Declared gaps

1. Codex cannot confirm which model served a run. We record the requested model as `requested, unconfirmed`.
2. Codex has no approval callback, so reviewers cannot ask permission mid-run. They run with approvals set to `never` and return questions in structured output.
3. Codex rate-limit reset times are not typed. A limit pauses the job with no promised reset time unless one can be parsed safely.

## 4. Authentication and billing

### Codex

| Fact | Label |
|---|---|
| `codex login status` prints the login mode and exits 1 when not logged in | Tested |
| **`codex login status` ignores `CODEX_API_KEY`.** It printed "Not logged in" while `exec` accepted the key | Tested |
| `OPENAI_API_KEY` alone is not used by `codex exec` in this version | Tested |
| **`forced_login_method="chatgpt"` with an API key active prints "Logging out".** It may erase stored credentials | Tested for the message; erasure assumed |
| The binary contains the string `Logged in using ChatGPT` | Read |
| OpenAI recommends API keys for automation; ChatGPT login gives subscription access | Secondhand |

Consequences: strip key variables from the environment, require the status to be exactly the ChatGPT mode, and only then pass `forced_login_method`. Never pass it to a login that is not already ChatGPT.

### Claude

| Fact | Label |
|---|---|
| Precedence: cloud provider, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper`, `CLAUDE_CODE_OAUTH_TOKEN`, named profiles, then the `/login` subscription | Read |
| In non-interactive mode `ANTHROPIC_API_KEY` is always used when present | Read |
| `claude auth status` reports `authMethod: "api_key"` and `apiKeySource` when a key is set | Tested |
| `forceLoginMethod: "claudeai"` does not change what `auth status` reports | Tested |
| macOS stores the login in Keychain, keyed to `CLAUDE_CONFIG_DIR` | Read |
| Subscription use can move to paid overage: `isUsingOverage`, `overageInUse` | Read |
| The exact `authMethod` value for a normal subscription login | **Assumed `claude.ai`; confirm in Phase 3** |

A scrubbed environment does not prove there is no credential. In this cloud container the Claude binary still found the hosting session's login. ReviewLoop development must not use that credential, and default tests must never start a real provider binary.

### Policy

Read on Anthropic's pages:

- Advertised plan limits "assume ordinary, individual usage of Claude Code and the Agent SDK."
- Developers building products or services, including with the Agent SDK, "should use API key authentication".
- Third-party developers may not offer Claude.ai login or route requests through plan credentials on behalf of their users, and may not collect or store those credentials.
- The rules do not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription."
- The help center's June 15, 2026 update says planned changes to Agent SDK usage are paused, and that usage still draws from subscription limits.

No page read explicitly approves or forbids a personal tool like ReviewLoop. **User decision (2026-12-23): subscription login, personal use only.** See [ADR 0005](../decisions/0005-auth-and-billing-guard.md). Distributing ReviewLoop to other people requires a new decision.

## 5. Isolation

| Fact | Label |
|---|---|
| Codex's sandbox blocked writes inside and outside the repository, and blocked network | Tested on Linux, default `codex sandbox` profile |
| **Codex's sandbox allowed reading a file outside the repository** | Tested, same profile |
| `codex exec` has `--ignore-user-config`, `--ignore-rules` and `--ephemeral`, which the SDK does not expose | Tested (help output), Read (SDK source) |
| `-c key=value` works but prints a deprecation warning | Tested |
| Claude's sandbox covers shell commands only; Read, Edit and Write run outside it | Read |
| Anthropic states Bash sandboxing "isn't a security boundary" | Read |
| `sandbox: {enabled: true}` fails closed by default if dependencies are missing | Read |
| `settingSources: []` stops project and user settings loading; managed settings still apply | Read |
| Nested Seatbelt sandboxes fail on macOS | Assumed; Phase 3 |
| Claude can reach its Keychain login from inside an outer Seatbelt profile | Assumed; Phase 3 |

## 6. Open items

R4, R5 and R6 were answered on 2026-12-24, for Linux and macOS, with the real programs against a local mock server. R3 and R8 were answered except for the Keychain. Method and results: [Phase 3 plan, section 2](../plans/PHASE_3.md#2-what-was-tested).

| # | Item | Needed by |
|---|---|---|
| R1 | Account access to all four models | Phase 3 |
| R2 | `authMethod` value for a subscription login | Phase 3 |
| R3 | Claude inside an outer Seatbelt sandbox, with Keychain | Phase 3 |
| R4 | `Glob` and `Grep` available in the bundled Claude binary, and the name of its structured-output tool | Phase 3 |
| R5 | `permissionMode: 'plan'` works together with `outputFormat` | Phase 3 |
| R6 | A Codex permission profile that denies reads outside the worktree | Phase 3 |
| R7 | Which JSON Schema features each provider accepts | Phase 3 |
| R8 | `codex exec` works with our launcher and a Keychain-stored login | Phase 3 |
| R9 | Read OpenAI's auth, model and terms pages directly. `developers.openai.com` was blocked here | Phase 3 |

## 7. Manual smoke test (macOS)

Run once, by the user, before Phase 3 is accepted. Only step 6 calls models.

1. Print the Codex login mode. Expect `Logged in using ChatGPT`.

   ```bash
   codex login status
   ```

2. Print the Claude login mode. Remove the email and organization before sharing the output.

   ```bash
   claude auth status
   ```

3. List the models Codex offers this account. Expect `gpt-6.2-sol` and `gpt-6.1-terra`.

   ```bash
   codex debug models | grep -oE '"slug":"[^"]+"'
   ```

4. Check for variables that would switch to metered billing. This prints names only. Expect no output.

   ```bash
   env | cut -d= -f1 | grep -E '^(ANTHROPIC_|OPENAI_|CODEX_API_KEY|CLAUDE_CODE_(OAUTH_TOKEN|USE_))'
   ```

5. Check that ReviewLoop agrees with all of that. Still no model call. Expect `Ready.`

   ```bash
   pnpm build && pnpm reviewloop doctor
   ```

6. Make one small run per role in temporary repositories. It uses plan quota, so it asks for confirmation first.

   ```bash
   REVIEWLOOP_LIVE=1 pnpm test:live
   ```

## Sources

Accessed 2026-12-23.

- npm registry metadata, types and source for the packages in section 1
- Codex 0.180.0 Linux binary: embedded model catalog and `--help` output
- [Claude Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- [Claude Code authentication](https://code.claude.com/docs/en/authentication)
- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- [Claude Code Bash sandboxing](https://code.claude.com/docs/en/sandboxing)
- [Use the Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
- Not read directly: [Codex authentication](https://developers.openai.com/codex/auth.md), [Codex configuration reference](https://developers.openai.com/codex/config-reference)
