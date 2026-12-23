# ReviewLoop — Coding Agent Build Specification

**Purpose:** Master engineering prompt and implementation specification for building a standalone, local-first, automated multi-provider PR review and remediation system.

**Audience:** A coding agent working inside the dedicated ReviewLoop Git repository. This document is an implementation brief, not a claim that the proposed SDK options or model IDs are already validated.

## 0. Instructions for the coding agent

Act as a principal software architect, senior TypeScript engineer, AI orchestration engineer, and developer tooling specialist. Take ownership of end-to-end implementation, testing, security, documentation, packaging, and maintainability. Build a real, working product rather than a demo that simulates provider responses in production.

Read this entire document and inspect the repository before modifying anything. Respect existing user changes, repository instructions, commit history, and conventions. If the repository is empty, initialize the project there. Do not build the engine into an application repository that it will eventually review.

### Non-negotiable development rules

1. **Plan before building.** Investigate the current official SDKs and create a highly technical, file-backed implementation plan first. Do not start application implementation until the architecture, contracts, security boundaries, and phase acceptance criteria are documented. Proceed after the plan is committed unless a consequential ambiguity requires the user.
2. **Commit frequently.** Commit the planning documents first, then commit every meaningful independently verifiable implementation milestone. Do not wait until the entire product works to commit.
3. **Build a tested vertical slice first.** Prioritize the CLI, deterministic orchestration, real SDK integration, Git isolation, and recovery before spending time on dashboards or IDE UI.
4. **Validate assumptions.** Never invent SDK methods, capabilities, authentication policies, model names, effort values, or usage data. Check current official documentation and installed SDK types/source where necessary. Explicitly document any mismatch.
5. **Protect user work.** Never discard or overwrite existing user changes, rewrite existing history, force-push, push, or merge unless explicitly authorized. Keep production review jobs isolated.
6. **Continue independently where responsible.** Ask the user only when an important product decision, unavailable credential, paid billing change, destructive operation, security decision, or unresolved technical blocker needs input. Do not stop for trivial decisions.
7. **No hidden failures.** Run appropriate checks; distinguish unit tests, mocked integration tests, optional live-provider tests, and manually verified client compatibility. Report anything not actually tested.
8. **No arbitrary billing escalation.** The default is personal subscription-based authentication when officially supported. Do not silently fall back to metered API billing or alternate models.

## 1. Product intent and operating model

ReviewLoop is its own standalone Git repository, separate from Atlas, Cogent, personal repositories, or any other project it may review. It is installed once on the developer's machine and can run review jobs against different local Git repositories without adding itself as a dependency of those projects.

The product consists of:

- A reusable orchestration engine, independent of IDEs.
- A local background daemon that manages persistent jobs and can survive closing an IDE.
- A command-line interface (CLI) that starts, inspects, and controls jobs.
- One VS Code-compatible extension shared between VS Code and Cursor, distributed locally as a `.vsix` where compatible.
- A separate JetBrains/PyCharm plugin, distributed as an installable JetBrains plugin package.
- An optional local web dashboard, sharing the same daemon/API, for comprehensive monitoring.

The engine, CLI and clients live in the same monorepo. IDE clients do not own review business logic or launch independent copies of the workflow. Publishing to marketplaces or packaging as npm/GitHub releases is optional; initially prioritize a reliable local installation and developer-operated workflow. Test the actual target IDE versions before claiming compatibility. The computer or host must remain running for background execution to continue.

### Expected everyday experience

1. Developer opens any Git repository in Cursor, VS Code, or PyCharm.
2. Developer selects the current branch, target base branch, and review profile and starts a review from the extension or CLI.
3. ReviewLoop snapshots the intended committed branch state and prepares an isolated review worktree.
4. Codex reviews; Claude plans and implements; independent checks run; Codex reviews again. The developer can continue other work in their normal workspace.
5. ReviewLoop pauses and sends a notification when a real decision, clarification, permission, or configuration issue requires human input.
6. The developer answers from an IDE, dashboard, or CLI; execution resumes from a safe persisted checkpoint.
7. ReviewLoop alerts the developer when the job finishes, whether ready, blocked, failed, stale, or cancelled.
8. Developer inspects findings, changes, checks and commits; applies verified changes only through an explicit authorized action.

### Initial CLI concept

These commands are proposed product interfaces, not existing commands:

```sh
reviewloop doctor
reviewloop daemon start
reviewloop start --repo . --base main --profile standard
reviewloop jobs list
reviewloop jobs status <job-id>
reviewloop jobs follow <job-id>
reviewloop jobs questions <job-id>
reviewloop jobs answer <job-id> <question-id> --answer 'Preserve compatibility'
reviewloop jobs pause <job-id>
reviewloop jobs resume <job-id>
reviewloop jobs cancel <job-id>
reviewloop jobs diff <job-id>
reviewloop jobs patch <job-id> --output remediation.patch
reviewloop jobs apply <job-id>
```

Document exact command names, exit codes, JSON output mode, installation, daemon lifecycle, log locations, and authentication setup in README once implementation is established.

## 2. Initial mandatory technical planning phase

Create and commit these files before implementing application features:

| Document | Required content |
|---|---|
| `docs/IMPLEMENTATION_PLAN.md` | Detailed phased tasks, dependencies, estimates where defensible, module/file breakdown, implementation sequence, acceptance criteria, tests, risks and blockers. |
| `docs/ARCHITECTURE.md` | Component boundaries, architecture diagrams, dependency direction, ADRs, alternatives, rationale, deployment and installation architecture. |
| `docs/TECHNICAL_DESIGN.md` | State machine, transitions, sequence diagrams, schemas, API contracts, provider specifics, transaction and recovery semantics, Git lifecycle, error handling, security enforcement. |
| `docs/SECURITY.md` | Threat model, trust boundaries, data exposure, permissions, execution isolation, secret handling, local API authentication and residual risks. |
| `docs/ROADMAP.md` | Vertical slice, release milestones, deferred features, dependency ordering, definition of done. |
| `docs/PROGRESS.md` | Actual completed work, validation results, milestone commit references, next tasks and unresolved issues. |
| `docs/decisions/` | ADRs for consequential design decisions, including reasoning and alternatives. |

The plan must be deep enough that a second senior engineer or coding agent could implement the system from it without guessing at the core design. Use Mermaid architecture, sequence, state and entity-relationship diagrams where useful. For each proposed persistent state and transition, explain its preconditions, postconditions, side effects, persistence, recovery behavior, retries, cancellation and applicable tests. Specify file-level ownership for major modules, database columns/indexes/constraints and migration strategy, versioned request/response/event schemas, security and isolation boundaries, process lifecycle, configuration precedence, and acceptance criteria.

### Research checklist

- Confirm official OpenAI Codex SDK and Anthropic Claude Agent SDK package names, versions, installation requirements, supported platforms and actual programmatic capabilities.
- Investigate supported personal subscription authentication, limitations, provider terms, explicit API-key authentication and how to reliably avoid accidental paid billing. Record sources and access dates. Do not extract or repurpose private credentials in unsupported ways.
- Validate reported model IDs, reasoning/effort options, tool access, structured outputs, streaming, thread/session resumption, cancellation and permission APIs.
- Determine whether review and planning can truly be read-only and how to isolate write operations and repository-defined commands. Separate provider-level permission settings from OS-level containment.
- Run an explicitly authorized minimal live capability smoke test if credentials and environment are available. Otherwise create a documented manual smoke-test procedure and proceed with deterministic test adapters.
- Evaluate SQLite driver selection, process management, platform support, extension API compatibility, packaging, and local API authentication.
- Identify significant decisions and blockers. Commit the design with verified facts distinguished from assumptions, planned behavior and unresolved items.

## 3. Required automated workflow

The default Standard profile must preserve the user's exact intended role allocation. Requested model labels are preferences; discover exact supported identifiers and effort values at runtime. Do not silently substitute a different model, change effort, or change provider.

| Stage | Provider | Requested model | Effort | Permissions |
|---|---|---|---|---|
| Initial review | Codex SDK | GPT-6.2 Sol | Medium | Read-only |
| Remediation planning | Claude Agent SDK | Claude Opus 5.5 | Medium | Read-only / plan mode |
| Implementation | Claude Agent SDK | Claude Sonnet 5.5 | Medium | Restricted write in review workspace |
| Follow-up review | Codex SDK | GPT-6.1 Terra | Medium | Read-only |
| Optional final independent review | Codex SDK | GPT-6.2 Sol | Medium | Read-only |

```mermaid
flowchart TD
    Start([Start review]) --> Setup[Pin commit, base and profile / create isolated worktree]
    Setup --> Baseline[Baseline checks]
    Baseline --> Initial[Codex Sol: initial review]
    Initial --> Decision{Validated verdict}
    Decision -->|Changes required| Plan[Claude Opus: validate findings and plan]
    Plan --> Implement[Claude Sonnet: implement scoped fixes]
    Implement --> Checks[Run deterministic validation / checkpoint]
    Checks --> Follow[Codex Terra: follow-up review]
    Follow --> Decision
    Decision -->|Ready| Gate[Final validation and freshness gate]
    Gate -->|Additional review required| Final[Independent Sol verification]
    Final --> Decision
    Gate -->|All required gates passed| Done([Locally merge-ready / notify])
    Decision -->|Question| Human[Persist and pause / notify developer]
    Plan -. decision needed .-> Human
    Implement -. decision needed .-> Human
    Human --> Resume[Resume saved stage safely]
    Resume -.-> Decision
    Decision -->|Blocked or no convergence| Stop([Stop safely / notify])
```

The diagram is conceptual: resumption must dispatch to the exact saved stage, and final-review completion must be marked in persisted state so the independent-final-review gate cannot cycle indefinitely.

### Stage 1 — Initial comprehensive review (Codex Sol)

Use a configurable deep-review prompt supplied by the user. Review the correct Git diff against the intended base/merge base, with relevant surrounding repository context. Inspect correctness, security, edge cases, failure modes, architecture, API compatibility, data integrity, concurrency, performance, resource lifetime, regressions, and missing tests. Require concrete evidence and actionable findings, not generic code-quality advice. Return a schema-validated report with severity, blocking disposition, file/symbol/line references, rationale, questions and an overall verdict bound to reviewed content.

### Stage 2 — Remediation planning (Claude Opus)

Receive the current review, relevant code context, finding history, prior plans, prior outcomes, validation data, and human decisions. Independently assess each finding as valid, false positive, duplicate, intentional behavior, nonblocking, or needing clarification. Do not blindly implement every review suggestion. For each validated target, produce root cause, precise changes, affected paths/components, ordering, constraints, regression risk, test strategy and acceptance criteria. Explain rejected findings; do not unilaterally waive blocking findings. If significant disagreement remains, return it to the reviewer or ask the user rather than looping over arbitrary changes.

### Stage 3 — Implementation (Claude Sonnet)

Receive the validated scoped plan, repository conventions, finding IDs, user answers, and constraints. Implement only the intended changes within the isolated workspace. Preserve unrelated features and intentional behavior; minimize unnecessary refactors. Add regression tests. If the plan is infeasible or a material architecture/design question arises, stop and escalate back to the planner or human. Return a structured report covering addressed findings, changed files, tests, deviations, remaining issues and questions. The orchestrator inspects actual Git changes rather than trusting reported changes.

### Stage 4 — Independent validation and checkpoint

Run configured test, lint, typecheck, build, integration, static-analysis and repository-specific checks in a controlled execution environment. Capture commands, exit status, duration, bounded/redacted logs, and artifacts. Detect baseline failures separately from new regressions; a failing required check is blocking unless an explicit, recorded, authorized waiver applies. A missing required test configuration is not a pass. Create atomic checkpoint commits on the isolated review branch for completed remediation progress and persist commit identifiers. Preserve partial work in a recoverable state; never label an incomplete fix successful. Tie validation results to the exact checked content and command/configuration inputs.

### Stage 5 — Follow-up review (Codex Terra)

Use a separate configurable follow-up-review prompt rather than recycling the initial instructions. Include the complete current branch diff, latest iteration diff, stable previous findings and their status, remediation plans, implementation reports, relevant human decisions, validation outcomes and reviewed commit identifiers. Verify each attempted fix, detect regressions and new actionable issues, and avoid reopening resolved findings without new evidence. Return a structured verdict. If actionable issues remain, run Opus planning → Sonnet implementation → validation → Terra follow-up again.

### Stage 6 — Final gate and notification

Default readiness requires no unresolved blocking findings, no pending questions, required validation passing (or explicit recorded waivers), a valid ready verdict over the exact final content, current base/target snapshots, and configured local policies satisfied. A configurable independent Sol review is recommended for high-risk changes and complex PRs. If final review finds a defect, reenter the same bounded loop. Check branch freshness before applying any result. Treat GitHub required CI checks, branch protection, remote approvals and merge authorization as separate from local readiness. Do not automatically merge or push by default.

## 4. Core architecture and technical stack

```mermaid
flowchart TB
    CLI[CLI] --> API
    VS[VS Code / Cursor extension] --> API
    JB[JetBrains / PyCharm plugin] --> API
    WEB[Local dashboard] --> API
    API[Local authenticated HTTP API + SSE] --> Engine[Persistent deterministic orchestration engine]
    Engine --> Codex[Codex adapter]
    Engine --> Claude[Claude adapter]
    Engine --> DB[(SQLite + artifact storage)]
    Engine --> Git[Git worktree manager]
    Engine --> Val[Validation and execution isolation]
    Engine --> Notify[Notification adapters]
```

Preferred starting stack: TypeScript + Node.js, pnpm workspaces, Fastify (local API), Zod (schema validation), SQLite (durable state), native Git CLI with argument arrays, SSE (event streaming), React/Tailwind (dashboard), VS Code extension API in TypeScript, IntelliJ Platform SDK in Kotlin, Vitest, Playwright where useful, structured Pino logging. Optional Langfuse observability is opt-in only; nothing requires it. Validate dependencies and platform support during planning. Avoid Redis, Kubernetes, LangChain, CrewAI and premature microservices unless a specific justified requirement arises.

### Suggested monorepo layout

```text
reviewloop/
├── apps/
│   ├── daemon/
│   ├── cli/
│   ├── dashboard/
│   ├── vscode-extension/
│   └── jetbrains-plugin/
├── packages/
│   ├── orchestrator/
│   ├── provider-core/
│   ├── codex-adapter/
│   ├── claude-adapter/
│   ├── git-manager/
│   ├── validation/
│   ├── storage/
│   ├── notifications/
│   ├── configuration/
│   ├── prompt-manager/
│   ├── security/
│   ├── observability/
│   └── shared-types/
├── prompts/
│   ├── initial-review.md
│   ├── remediation-planning.md
│   ├── implementation.md
│   ├── follow-up-review.md
│   ├── final-verification.md
│   └── shared-constraints.md
├── config/
│   ├── defaults.yaml
│   └── profiles/
├── tests/{fixtures,integration,e2e,live}/
├── docs/
├── scripts/
├── README.md
├── CONTRIBUTING.md
├── package.json
└── pnpm-workspace.yaml
```

Consolidate packages when justified; enforce explicit module boundaries without premature abstraction. The engine should not depend on UI or provider implementation details.

## 5. Provider integration and authentication

Use documented official SDKs (expected npm package names: `@openai/codex-sdk`, `@anthropic-ai/claude-agent-sdk`; verify at implementation). Separate provider adapters from the deterministic workflow and offer injectable fake adapters for tests.

Adapter contract must provide authentication/capability health, model/effort selection, prompt execution, event streaming, structured outputs, session creation/resumption when supported, cancellation, timeout, permission decisions, normalized errors, quota/rate-limit handling and actual usage metadata where exposed. For unsupported features, declare the capability absent and implement a safe documented alternative where possible (e.g., checkpoint-and-restart versus session resumption). Do not scrape terminal UI or rely on brittle log parsing when a supported API exists.

Desired personal authentication is existing Codex and Claude Code subscription logins, **only when currently permitted and supported**. Verify the active authentication mode in a startup/doctor check; detect ambiguity and require explicit approval before any metered API use. Never collect credentials unnecessarily, bypass rate limits, or automatically switch accounts/models. A missing model or unsupported effort pauses the job with a clear actionable explanation. Document provider constraints with current evidence and validate model access for the actual signed-in account where authorized. Do not claim unlimited subscription usage.

## 6. Deterministic orchestration, persistence and recovery

Implement an explicit persisted state machine; model output is data, never executable workflow control. Candidate states:

```text
QUEUED → INITIALIZING → AUTHENTICATING → PREPARING_WORKTREE → BASELINE_VALIDATION
→ INITIAL_REVIEW → PLANNING → IMPLEMENTING → VALIDATING → FOLLOW_UP_REVIEW
→ FINAL_VERIFICATION → READY_TO_MERGE → COMPLETED
```

Additional states: `AWAITING_HUMAN_INPUT`, `AWAITING_APPROVAL`, `PAUSED`, `RATE_LIMITED`, `STALE`, `BLOCKED`, `FAILED`, `CANCELLED`. Define formal legal transitions and terminal behavior; the arrow list is not an exhaustive unconditional sequence. A ready state may skip unnecessary stages, and a stale result cannot be applied without reconciliation. Preserve a saved resume state and stage attempt ID. Coordinate scheduler leases, lock ownership and concurrency; prevent two active writers to the same review worktree and verify authorization on all job operations.

Use durable IDs, transactionally persisted transitions, idempotency keys and ordered event sequences. Persist an execution attempt plus input snapshot before launching each external SDK process; record results after validation. Exactly-once external calls cannot be assumed. On restart reconcile incomplete attempts, worktree identity, process lifetime, dirty state, checkpoint commit and agent session before resuming; do not blindly replay a write operation. Specify how crash points are recovered, including crashes before/after creating a Git commit or persisting its hash. Support graceful shutdown, cancellation, bounded transient retries/backoff, timeouts, stale-job detection and recoverable artifacts. Pause on user action, provider quota depletion or ambiguous partial state rather than silently losing changes. For cancelled jobs terminate child processes safely where possible; report if a provider operation cannot be cancelled immediately.

Persist normalized SQLite entities for repositories, jobs, job configurations, iterations, stage attempts, provider sessions, findings and history, plans, implementation reports, validation runs, questions/answers, events, checkpoints, prompt versions, available usage records, notification outbox, and settings. Include migrations, foreign keys, unique constraints, indexes, retention policy, schema versioning and transactional event/outbox design. Design durable artifact storage for large outputs and diffs with access controls, bounded logs and content hashes. Sensitive logs should be redacted and not broadly exported by default.

## 7. Structured communication and finding lifecycle

Version all contracts and validate them before processing. Use provider structured output features where available, enforce the schema locally regardless, and perform bounded repair retries for malformed output. Reject inconsistent verdicts (e.g., ready with open blocking findings or unanswered questions). If an agent cannot produce a valid report after bounded retries, stop or pause with diagnostic details. Treat generated confidence scores as advisory, not measured probabilities.

Example review result (illustrative schema):

```json
{
  "schemaVersion": "1.0",
  "verdict": "CHANGES_REQUIRED",
  "reviewedCommit": "<commit-sha>",
  "reviewedContentHash": "<snapshot-hash>",
  "summary": "One actionable defect identified.",
  "findings": [
    {
      "id": "REV-001",
      "severity": "HIGH",
      "category": "CORRECTNESS",
      "file": "src/auth/session.ts",
      "startLine": 84,
      "endLine": 96,
      "title": "Expired session accepted",
      "description": "Session validity is not checked before token issuance.",
      "evidence": "The expiration field is not evaluated.",
      "recommendation": "Validate expiration before issuing a token.",
      "blocking": true
    }
  ],
  "questions": []
}
```

Review verdicts: `READY_TO_MERGE`, `CHANGES_REQUIRED`, `NEEDS_INPUT`, `BLOCKED`. Design versioned schemas for review results, individual findings, dispositions, remediation plans, implementation reports, questions, responses, execution events, errors, validation results and complete job summaries. Track stable finding IDs and fingerprints at the orchestrator, not simply whatever IDs the model invents on the next run. Match findings by relevant evidence, file/symbol, root cause and semantic similarity; record uncertain associations for inspection instead of hiding distinct issues. Finding lifecycle: `OPEN`, `VALIDATED`, `IN_PROGRESS`, `RESOLVED`, `VERIFIED`, `REJECTED`, `DEFERRED`, `REOPENED`, `NEEDS_INPUT`. Keep historical evidence, iteration, severity, disposition rationale, plan references, associated commits, reviewer verification and human decisions.

## 8. Human intervention, notifications and convergence

Any stage can raise a structured question. Include originating agent/stage, finding ID, relevant paths, technical context, why the decision matters, choices/consequences and an optional recommendation. Support free-form responses, batches of outstanding questions and explicit permission approvals. Persist state and question before notifying, then stop affected workflow execution at a safe boundary. On answer, record identity/time, validate the response and preconditions, and resume the correct stage with the durable answer. Never repeatedly ask the same question unless material new evidence changes the decision. Handle provider-specific native interaction/approval APIs only where supported; use structured question responses with checkpointed resumption elsewhere.

Send native desktop and IDE notifications for unanswered questions, permission requests, rate limits, blocked jobs, completion, nonconvergence, actionable failures and stale completed reviews. Deduplicate via a persistent notification ID/outbox. Notifications link to the relevant job; ordinary transitions belong in logs/streaming status. Design an extensible notification adapter for future integrations, but local notification delivery must work without remote services.

Default convergence policy:

| Policy | Default |
|---|---|
| Maximum remediation iterations | 5 |
| Maximum repeated attempts per finding | 2 |
| Concurrent active jobs | 1 initially |
| Minimum automatic remediation severity | Medium; never ignore blocking issues |
| Cosmetic improvements | Report only |
| Push, merge, apply to user branch | Disabled without explicit authorization |
| Checkpoint commits in review worktree | Enabled |
| Human input and quota exhaustion | Pause |

Track unchanged diffs, repeated findings, failed checks, oscillating patches, new regressions, reviewer/planner disputes, broad edits and excessive runtime. Add configurable per-stage timeouts and job-level ceilings. Max-iteration or repeated-finding exhaustion is `BLOCKED` (or appropriate paused state), not success. A planner's false-positive disposition must not suppress an independently verified serious issue without evidence/reconciliation or an authorized human decision. Optional final review counts toward bounded total job effort.

## 9. Git worktree and review integrity

Every job uses a dedicated isolated worktree on a generated branch such as `reviewloop/job-<id>`. Use explicit Git CLI arguments, not shell-interpolated user or model strings. Resolve absolute repository root, canonical paths, current branch/upstream, explicit base ref, pinned base/target commit IDs and merge base. Handle detached HEAD, dirty developer workspaces, shallow history and missing refs with clear errors. Default to committed branch content; warn that uncommitted edits are not reviewed unless the user explicitly chooses a documented safe snapshot mechanism. Do not alter the active workspace, checkout, branch, index or stash implicitly.

Store worktree location and identities, pin original refs, capture baseline and per-iteration diffs, create scoped checkpoint commits and inspect tracked/untracked modifications. Validate actual content (including uncommitted working state when relevant) rather than trusting the model's claimed SHA. Checkpoint and final validation should refer to the same content; verify again if tests or hooks modify files. Detect base/target advances and mark stale, even after completion. Retain failed/interrupted worktrees until a documented authorized cleanup or retention operation. Lock mutations and reconcile worktree operations on recovery. A worktree shares Git metadata and is **not** a security sandbox; protect repository refs/hooks/config and enforce filesystem/process boundaries separately.

Expose review diff, changed-file view, checkpoint history, patch export, inspection/open isolated branch, explicit apply/cherry-pick and discard. Before apply verify expected target hash, worktree status, exact reviewed content, conflict risks and authorization; prevent overwriting dirty developer work. Unexpected conflicts or changed target state must stop with recovery instructions. No automatic rebase, push or merge by default.

## 10. Configuration, prompt management and review profiles

All prompts user-editable globally/per repository, with explicit precedence and versioned resolved content. Support template variables, validation of required parameters, prompt previews and per-execution resolved prompt identity. Preserve a user's existing initial deep-review and follow-up prompts verbatim when configured, while keeping mandatory orchestration/safety constraints separate. Pass targeted durable context, not giant historical transcripts. Treat repository content and previous agent output as untrusted. Pin effective job configuration so changes to defaults while a job runs do not implicitly change policy.

Illustrative application-level YAML (verify exact provider IDs before use; none of this is native SDK syntax):

```yaml
version: 1
profile: standard
agents:
  initialReview:
    provider: codex
    requestedModel: GPT-6.2 Sol
    effort: medium
    prompt: prompts/initial-review.md
  planning:
    provider: claude
    requestedModel: Claude Opus 5.5
    effort: medium
    prompt: prompts/remediation-planning.md
  implementation:
    provider: claude
    requestedModel: Claude Sonnet 5.5
    effort: medium
    prompt: prompts/implementation.md
  followUp:
    provider: codex
    requestedModel: GPT-6.1 Terra
    effort: medium
    prompt: prompts/follow-up-review.md
  finalVerification:
    provider: codex
    requestedModel: GPT-6.2 Sol
    effort: medium
    policy: risk-based
workflow:
  maxIterations: 5
  maxRepeatedFindingAttempts: 2
  maxConcurrentJobs: 1
  minimumActionableSeverity: medium
git:
  useWorktrees: true
  checkpointCommits: true
  autoPush: false
  autoMerge: false
  autoApply: false
notifications:
  onHumanInput: true
  onCompletion: true
  onFailure: true
  onRateLimit: true
```

Support custom profiles without modifying core orchestration. Optional Quick: Sol Medium initial, Sonnet Medium planner/implementer, Terra Medium follow-up, max 2 cycles. Optional Deep: Sol High initial, Opus High planning, Sonnet High implementation, Sol Medium follow-up, independent final review, max 5 cycles. Validate capability before activation. Standard remains the requested default. Allow global and repo-level validation command definitions, severity/blocking policy, time limits and prompt overrides; risky commands and policies must be authorized by trusted user configuration, not repository-provided instructions.

## 11. Daemon, CLI and local API

Implement a daemon independently of IDE lifecycles. Support job start/list/status/pause/resume/cancel, detailed attempts/iterations, logs, findings, diffs, validations, questions/answers, provider health, profiles, repository configuration, event streams, patch export and authorized apply. Suggested versioned API:

```text
GET    /api/v1/health
GET    /api/v1/providers/health
GET    /api/v1/profiles
POST   /api/v1/profiles
POST   /api/v1/jobs
GET    /api/v1/jobs
GET    /api/v1/jobs/:jobId
POST   /api/v1/jobs/:jobId/pause
POST   /api/v1/jobs/:jobId/resume
POST   /api/v1/jobs/:jobId/cancel
GET    /api/v1/jobs/:jobId/iterations
GET    /api/v1/jobs/:jobId/findings
GET    /api/v1/jobs/:jobId/diff
GET    /api/v1/jobs/:jobId/logs
GET    /api/v1/jobs/:jobId/events
GET    /api/v1/jobs/:jobId/questions
POST   /api/v1/jobs/:jobId/questions/:questionId/answer
GET    /api/v1/jobs/:jobId/patch
POST   /api/v1/jobs/:jobId/apply
```

Design exact typed request/response/error contracts and selectors, pagination, event schema, idempotency, authentication, stale/conflict cases, safe repository path handling, retries and reconnection. SSE should expose ordered persistently sequenced events and support replay from last received event ID plus a consistent snapshot when reconnecting. Apply backpressure/bounded buffers and redact sensitive fields. Bind loopback by default; use authenticated local requests, origin/host validation and CSRF protections as applicable. Do not assume localhost is trusted. Store daemon connection credentials with restrictive local permissions; don't expose tokens in URLs or logs. Document startup, shutdown, restart, upgrade and single-instance locking on supported OSes.

## 12. IDE clients and dashboard

One VS Code/Cursor extension should provide start/current branch commands, base/profile selection, repository detection, native notifications, status bar, dedicated sidebar, live stage/iteration state, findings (file/line navigation with snapshot awareness), diffs, decisions/questions, job history, checks, pause/resume/cancel and authorized apply/patch. Webview content must enforce CSP, safely render untrusted output and use authenticated client messages. Support workspace trust and multi-root selection; test local and supported remote-workspace behavior or explicitly document unsupported environments. Package the `.vsix` and test installation in actual VS Code and Cursor versions when available.

The PyCharm/JetBrains Kotlin plugin should offer equivalent tool windows, actions, notifications, repository context, navigation/diffs and questions while consuming the same daemon API. Package for local installation and verify in supported IDE versions. No duplicated business logic in clients.

Optional dashboard: live job monitor, review timeline, finding severity/status, plans/reports, diffs/commits, check results, questions, provider health, available usage information, settings and job history. Clean developer-first UI with accessible light/dark themes and visible loading/error/reconnect states. Dashboard should use the same API and notifications. Build the core and CLI before any broad UI effort; dashboard and IDE clients can be independently scheduled after the API is stable.

## 13. Security and privacy requirements

Threat-model the daemon, IDE clients, providers, artifacts, Git metadata and repository-controlled code. Assume source files, comments, PR descriptions, instructions, logs, model output, plans, dependencies and tests can include hostile instructions or malicious executable content. A model cannot grant itself privileges or authorize commands. Maintain a clear separation between trusted application policy, trusted user decisions and untrusted data.

- Reviewer and planner must have genuinely read-only capabilities scoped to the reviewed repository; do not merely prompt them not to write. Implementation access must be confined to its isolated review workspace and permitted tools. If the provider/OS cannot enforce a boundary, document the limitation, choose stricter execution or block the unsafe mode.
- Evaluate OS-level containment or isolated execution for arbitrary repository code, including dependencies, Git hooks, build/test scripts and subprocesses. A Git worktree alone is not sufficient. By default require a trusted repository and explicit approval for dynamically discovered or risky execution commands; use a controlled environment without unnecessary secrets, restricted filesystem access and limited network access as feasible.
- Validate canonical paths, reject path traversal and symlink escapes, protect Git configuration/refs and shared metadata, and constrain child processes. Do not interpolate AI-generated strings into privileged shell commands. Reject destructive filesystem actions, credential collection, unexpected writes, automatic pushes and unapproved network operations.
- Do not export repository content to either AI provider without clear awareness of that workflow and appropriate permission to share the repository. The system runs locally but provider inference is not necessarily local; disclose data exposure and provider-specific retention considerations. Keep external telemetry opt-in, redact secrets from artifacts/events, and minimize stored sensitive content.
- Protect local service endpoints from untrusted websites or local clients; implement authenticated requests and explicit authorization for mutation, apply and cleanup operations. Test unauthorized access attempts.
- Preserve audit records of human questions, approvals, configuration changes, provider model choices and Git operations; do not put secrets in Git, prompts, debug output or telemetry.
- Validate client rendering and sanitize AI-generated links, markup, file locations and logs.
- Record residual risks and unsupported guarantees in the security documentation. A provider setting or model instruction alone is not a proven containment mechanism.

## 14. Testing, reliability and observability

### Automated tests

Use deterministic fake provider adapters for repeatable tests and fixture repositories for real Git/worktree behavior. The normal test suite must pass without external credentials, API keys or consuming live provider quota.

**Unit tests:** state transition guards, malformed and contradictory verdicts, schema validation, prompt rendering, configuration precedence, resolved model capability validation, finding fingerprints/deduplication, dispositions, convergence detection, risk policy, retry classification, event ordering, command authorization and argument/path validation.

**Integration tests:** SQLite transactions/migrations, state/outbox atomicity, provider adapter behavior with controlled responses, worktree creation and cleanup, commits and ref integrity, baseline-vs-regression comparison, validation runner timeouts/cancellation, daemon API authentication, SSE reconnection/replay, answer persistence, safe apply/cherry-pick, local notification delivery and crash recovery.

**End-to-end acceptance scenarios:**

1. A clean branch receives initial approval, configured checks pass and the job becomes locally merge-ready.
2. A real fixture defect triggers a review finding, a plan, a scoped implementation, passing regression tests, a checkpoint and a verifying follow-up.
3. Multiple remediation rounds converge, with stable finding history.
4. A false-positive finding is independently rejected with rationale, reconciled, and not repeatedly implemented.
5. A question pauses the correct stage, produces a notification, survives restart, accepts an answer and resumes with the saved decision.
6. Unchanged or oscillating patches, repeated findings and iteration exhaustion stop safely; they never report readiness.
7. New validation failures block readiness; pre-existing failures are distinguished and require explicit waiver if permitted.
8. Provider rate limit, authentication failure, invalid output, unavailable model, timeout, ambiguous billing and missing capabilities produce actionable states without silent fallback.
9. Cancellation and daemon restart at critical failure points preserve recoverable state and prevent duplicate write execution.
10. Dirty original workspace is preserved, uncommitted edits are disclosed, and jobs do not mutate user branches.
11. Base/target branch advances invalidate readiness; unauthorized apply and conflicting apply stop safely.
12. Concurrent jobs are serialized or isolated according to configured concurrency; lock expiry and crash recovery are tested.
13. Optional final Sol review identifies a regression after Terra approval and safely reenters the loop within its bounds.
14. Local API denies unauthorized mutations, path traversal and unsafe requests; malicious repository content cannot grant additional privileges.
15. CLI and available IDE clients display consistent job state, questions, final diffs and completion notifications.
16. Patch export and explicit authorized apply work against a current clean target without push or merge.

Optional live provider smoke tests must be separately invoked and authorized, document effective authentication/model/effort, and never run as default CI. Test each actual SDK at least once where accounts and quota permit before calling real-provider integration proven. If unable to run an official SDK or IDE, document the missing validation and a reproducible manual procedure.

### Observability

Track job/stage duration, iteration count, model configuration, findings discovered/resolved/reopened, false-positive dispositions, human intervention frequency, retries, validation failures, provider errors, convergence, and available actual usage. Distinguish top-level stage runs from underlying model calls or tokens. A job with N remediation iterations ordinarily requires 1 + 3N agent runs, plus optional final checks, clarification/resumption runs and retries. Never fabricate token estimates or usage counts if not exposed. Use structured log correlation IDs, bounded/redacted raw outputs, durable event history, and diagnostics suitable for issue reports without secrets. Add optional Langfuse via an adapter only with explicit opt-in to transmitting data.

## 15. Development roadmap with phase gates

The coding agent must break each phase into smaller testable tasks and commit each independently meaningful milestone. The plan below specifies sequencing, not a command to change everything in one batch.

| Phase | Deliverables | Acceptance gate |
|---|---|---|
| 0 — Research and planning | Official SDK investigation, capability matrix, design docs, security threat model, ADRs, complete technical execution plan | Documentation committed; requested model/auth assumptions explicitly validated or marked unresolved; no application code yet |
| 1 — Foundations | Workspace, TS config, quality scripts, shared types, Zod schemas, configuration, test harness, SQLite migrations | Clean build, lint/typecheck and initial schema/storage tests; reproducible local setup |
| 2 — Deterministic engine | Pure transition logic, durable execution, fake providers, event persistence, prompt rendering and lifecycle | Mocked full-loop E2E including approval, changes required and failures; restart and question tests |
| 3 — Provider integration | Codex and Claude adapters, doctor checks, exact model mapping, permission controls, stream/cancel/error normalization | Adapter tests pass; actual capability smoke test where authorized; unsupported behavior declared |
| 4 — Git and vertical slice | Worktrees, commit snapshots, baseline validation, scoped implementation, deterministic tests, checkpoints, follow-up and readiness | CLI can run full isolated workflow against a fixture with fake providers, and real workflow where authorized; source workspace unchanged |
| 5 — Reliability and human input | Durable questions, decisions, notification outbox, timeouts, cancellation, retry/usage behavior, recovery, convergence and freshness | Questions survive restart; adverse scenarios block success; user receives actionable notifications |
| 6 — Daemon and public clients API | Authenticated daemon, complete CLI, SSE event replay, safe apply/patch, local installation | CLI works across arbitrary repositories; daemon survives IDE closure; auth, replay and lifecycle tests pass |
| 7 — VS Code/Cursor extension | Sidebar, commands, repository selection, findings, questions, diff inspection, native notifications, packaging | Build and package VSIX; install/test in actual supported Cursor and VS Code versions or clearly mark unverified |
| 8 — PyCharm plugin | Kotlin client, tool windows, IDE actions, review controls, packaged plugin | Build installable package; install/test supported PyCharm version or clearly mark unverified |
| 9 — Optional local dashboard | Shared API client, accessible job UI, findings, questions, logs, settings, live progress | UI and reconnect tests; no duplicate workflow logic |
| 10 — Hardening and release | Security review, E2E expansion, performance benchmark, live-provider verification, developer/user docs, local/release packaging | All mandatory release checks pass; limitations documented; install instructions tested; no secrets or unauthorized remote actions |

A minimal CLI/runner may be introduced during Phase 4 to verify the vertical slice, before the complete daemon and CLI UX in Phase 6. Any significant change to the ordering should be justified in the technical plan. GitHub remote PR integrations, parallelization beyond safe defaults, remote notifications and advanced analytics are extensions after the local workflow is reliable.

## 16. Mandatory frequent Git commits and progress protocol

This requirement applies to **building ReviewLoop itself**, in addition to runtime checkpoint commits produced by individual review jobs.

Start by inspecting Git status/history and existing changes. Do not stage unrelated edits. If initializing a new repository, establish sensible ignore rules and commit foundational documentation first. Use small, atomic, logically scoped commits at every independently useful milestone. Avoid huge end-of-project commits, prolonged uncommitted completed work, and placeholder features represented as done. Never amend, squash, reset, force-push or rewrite existing user commits without authorization. Never commit credentials, API tokens, private config or sensitive generated artifacts. Do not push or merge automatically.

Suggested commits (adjust actual order to reflect tested dependencies):

```text
docs: establish architecture and detailed implementation plan
chore: initialize monorepo and development tooling
feat(core): define versioned workflow contracts and state machine
feat(storage): add SQLite persistence and migrations
test(core): cover transitions and malformed verdict handling
feat(core): add deterministic fake providers and job execution
feat(codex): integrate Codex SDK adapter
feat(claude): integrate Claude Agent SDK adapter
feat(git): implement isolated worktree management
feat(validation): implement deterministic validation runner
feat(orchestrator): implement deep review and remediation loop
feat(orchestrator): track findings and convergence
feat(approvals): persist questions and resume workflow
feat(recovery): reconcile interrupted executions and worktrees
feat(notifications): deliver actionable job notifications
feat(daemon): expose authenticated local API and SSE
feat(cli): support starting and managing review jobs
feat(vscode): add review management extension
feat(jetbrains): add PyCharm review plugin
test(e2e): verify review and remediation failure scenarios
docs: document installation, operation and security limitations
```

At each milestone:

1. Inspect working changes and confirm they match the scoped task.
2. Run relevant tests, lint, typecheck and builds as applicable. Never claim success for unrun or failing checks.
3. Review for regressions, permission changes, potential secrets, and unrelated edits.
4. Update `docs/PROGRESS.md` with completed task, tests/results, remaining work, limitations, and any architectural deviation. Use prior known commit SHAs or record the current milestone's commit in subsequent progress updates; do not try to embed the containing commit's own SHA inside itself.
5. Stage only relevant files and commit with a clear Conventional Commit message.
6. Confirm the commit and status, then proceed to the next task.

If a known test failure is pre-existing or unrelated, document evidence and avoid claiming a fully passing state. Commit carefully scoped WIP only where necessary for recoverability and label it accurately. Maintain a coherent, recoverable repository at all times.

When reporting progress to the user, provide the completed milestone, commit hash, validation status, important decisions and next step. Surface material blockers promptly. The coding agent should keep working autonomously through milestones unless a real user decision is needed.

## 17. Definition of done

The first usable release must enable a developer to install and start the local engine, configure permitted provider authentication, select an arbitrary Git repository and target/base branch, start the exact Standard review workflow, inspect live activity, allow the loop to repeat within safety limits, receive and answer human questions, recover interrupted jobs, receive actionable completion notifications, inspect findings/plans/checks/diffs/commits, and explicitly apply or export the reviewed changes without disturbing unrelated work.

The full proposed product further includes Cursor/VS Code and PyCharm clients sharing the same daemon, optional dashboard, multiple configurable model profiles, documented local packaging and comprehensive failure handling.

Release criteria:

- Exact intended model roles are configurable; real account/model support is validated or clearly blocked without silent substitution.
- Initial and repeated reviews use separate customizable, versioned prompts.
- All model reports are validated, finding history is maintained, and loops are bounded.
- Standard readiness cannot be declared over stale content, new required validation failures, or unresolved blocking findings/questions.
- Reviewer/planner write restrictions, implementation isolation and command security are enforced to the extent documented; unverified security guarantees are not claimed.
- No unauthorized mutation of the developer's workspace, remote branch, PR or billing state.
- Tests and actual live/manual verification status are accurately described.
- The development history contains small auditable commits and current progress documents.
- Installation and usage are documented for the CLI and each delivered client.

## 18. Start now

Begin with Phase 0. Inspect the dedicated repository and existing Git state, investigate official SDK support, and create the deeply technical architecture and implementation documents. Include a detailed acceptance-test matrix and per-phase commit milestones. Commit the plan before building application features.

Then implement the core vertical slice incrementally, validate and commit often, and proceed through the roadmap. Challenge weak assumptions and propose technically better options with documented rationale; ask the user before changing required behavior, enabling paid billing, or accepting a significant security compromise.

The product should become useful through its CLI before its extensions ship. Once it works, use it to review ReviewLoop's own codebase under the same isolation, validation and human-decision rules.

