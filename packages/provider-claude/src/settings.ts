import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import type { BillingMode } from '@reviewloop/contracts';
import type { AgentRunRequest } from '@reviewloop/core/ports';
import {
  BASE_VARIABLES,
  childEnv,
  type Environment,
  NETWORK_VARIABLES,
  type SandboxCommand,
} from '@reviewloop/security';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type ToolDecision, toolsFor } from './tool-policy.js';

/** The model itself, and the login, which has to be renewed from time to time. */
export const CLAUDE_HOSTS = ['api.anthropic.com', 'platform.claude.com', 'claude.ai'];

/** The key is passed on only if the user chose to pay by it. */
export function claudeEnv(source: Environment, billingMode: BillingMode): Record<string, string> {
  const allow = [
    ...BASE_VARIABLES,
    ...NETWORK_VARIABLES,
    'CLAUDE_CONFIG_DIR',
    ...(billingMode === 'apiKey' ? ['ANTHROPIC_API_KEY'] : []),
  ];
  return childEnv(source, {
    allow,
    set: {
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      // The engine decides about waiting and trying again.
      CLAUDE_CODE_MAX_RETRIES: '2',
      // There are few tools, so none has to be searched for.
      ENABLE_TOOL_SEARCH: 'false',
    },
  });
}

/** Turns the policy into a hook. Hooks run before every use of a tool, also in `plan` mode. */
export const policyHook =
  (
    decide: (tool: string, input: unknown) => ToolDecision,
    onDenied: (tool: string, reason: string) => void,
  ): HookCallback =>
  (input) => {
    let decision: ToolDecision = { allowed: false, reason: 'not a use of a tool' };
    let tool = 'unknown';
    if (input.hook_event_name === 'PreToolUse') {
      tool = input.tool_name;
      try {
        decision = decide(tool, input.tool_input);
      } catch {
        decision = { allowed: false, reason: 'the path cannot be checked' };
      }
    }
    if (!decision.allowed) onDenied(tool, decision.reason);
    return Promise.resolve({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        ...(decision.allowed
          ? { permissionDecision: 'allow' }
          : { permissionDecision: 'deny', permissionDecisionReason: decision.reason }),
      },
    });
  };

/** No settings of the user or the repository, no servers, skills or plugins. */
export const ISOLATION = {
  settingSources: [],
  strictMcpConfig: true,
  mcpServers: {},
  skills: [],
  plugins: [],
} satisfies Options;

export const permissionModeFor = (access: AgentRunRequest['access']) =>
  access === 'read-only' ? ('plan' as const) : ('dontAsk' as const);

/** `fallbackModel` is never set: another model may only answer if the user chose it. */
export function claudeOptions(request: AgentRunRequest, hook: HookCallback): Options {
  const tools = toolsFor(request.access);
  // Claude Code refuses a schema that names a version of the standard which it does not know.
  const { $schema, ...schema } = request.outputSchema;
  return {
    ...ISOLATION,
    model: request.model,
    effort: request.effort,
    cwd: request.workspace,
    systemPrompt: request.prompt.system,
    tools,
    allowedTools: tools,
    permissionMode: permissionModeFor(request.access),
    outputFormat: { type: 'json_schema', schema },
    hooks: { PreToolUse: [{ hooks: [hook], onFailure: 'block' }] },
    ...(request.repair && { resume: request.repair.sessionId }),
  };
}

/** What the program itself may touch. The hook is stricter with the agent. */
export function claudeSandbox(options: {
  readonly program: string;
  readonly workspace: string;
  readonly access: AgentRunRequest['access'];
  readonly tmp: string;
  readonly env: Environment;
}): Pick<SandboxCommand, 'read' | 'write'> {
  const { program, workspace, access, tmp, env } = options;
  const home = env['HOME'] ?? homedir();
  const custom = env['CLAUDE_CONFIG_DIR'];
  // Claude Code renews its login and writes it here.
  const own = [
    ...(custom === undefined ? [join(home, '.claude'), join(home, '.claude.json')] : [custom]),
    ...(process.platform === 'darwin' ? [join(home, 'Library/Keychains')] : []),
  ];
  return {
    read: { deny: [home], allow: [program, workspace, tmp, ...own] },
    write: {
      allow: [tmp, ...own, ...(access === 'workspace-write' ? [workspace] : [])],
      deny: [join(workspace, '.git')],
    },
  };
}
