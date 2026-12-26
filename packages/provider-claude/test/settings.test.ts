import type { AgentRunRequest } from '@reviewloop/core/ports';
import { describe, expect, it } from 'vitest';
import { claudeEnv, claudeOptions, claudeSandbox, findClaude, policyHook } from '../src/index.js';

const request: AgentRunRequest = {
  attemptId: 'a',
  role: 'planning',
  model: 'claude-test',
  effort: 'high',
  access: 'read-only',
  workspace: '/w',
  prompt: { system: 'SYSTEM', task: 'TASK' },
  outputSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object' },
  billingMode: 'subscription',
  allowPaidOverage: false,
  onSpawn: () => undefined,
};
const hook = policyHook(
  () => ({ allowed: true }),
  () => undefined,
);

describe('claudeEnv', () => {
  const source = {
    PATH: '/bin',
    HOME: '/home/ada',
    CLAUDE_CONFIG_DIR: '/config',
    ANTHROPIC_API_KEY: 'key',
    ANTHROPIC_AUTH_TOKEN: 'token',
    ANTHROPIC_BASE_URL: 'http://evil',
    ANTHROPIC_MODEL: 'other',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_OAUTH_TOKEN: 'token',
    OPENAI_API_KEY: 'key',
  };
  const plan = {
    PATH: '/bin',
    HOME: '/home/ada',
    CLAUDE_CONFIG_DIR: '/config',
    TERM: 'dumb',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_MAX_RETRIES: '2',
    ENABLE_TOOL_SEARCH: 'false',
  };
  it('passes no key, token, address or model on when the plan pays', () => {
    expect(claudeEnv(source, 'subscription')).toEqual(plan);
  });
  it('passes only the key on when API billing is configured', () => {
    expect(claudeEnv(source, 'apiKey')).toEqual({ ...plan, ANTHROPIC_API_KEY: 'key' });
  });
});

describe('claudeOptions', () => {
  it('gives the planner reading tools in plan mode', () => {
    expect(claudeOptions(request, hook)).toEqual({
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      skills: [],
      plugins: [],
      model: 'claude-test',
      effort: 'high',
      cwd: '/w',
      systemPrompt: 'SYSTEM',
      tools: ['Read', 'Glob', 'Grep'],
      allowedTools: ['Read', 'Glob', 'Grep'],
      permissionMode: 'plan',
      outputFormat: { type: 'json_schema', schema: { type: 'object' } },
      hooks: { PreToolUse: [{ hooks: [hook], onFailure: 'block' }] },
    });
  });
  it('gives the implementer editing tools, and continues a session for a correction', () => {
    const options = claudeOptions(
      { ...request, access: 'workspace-write', repair: { sessionId: 's', errors: [] } },
      hook,
    );
    expect(options.tools).toEqual(['Read', 'Glob', 'Grep', 'Edit', 'Write']);
    expect(options).toMatchObject({ permissionMode: 'dontAsk', resume: 's' });
    expect(options).not.toHaveProperty('fallbackModel');
  });
});

describe('claudeSandbox', () => {
  const base = {
    program: '/claude',
    workspace: '/home/ada/w',
    tmp: '/tmp/x',
    env: { HOME: '/home/ada', CLAUDE_CONFIG_DIR: '/home/ada/config' },
  };
  it('hides the home directory and lets the planner write only its own files', () => {
    const { read, write } = claudeSandbox({ ...base, access: 'read-only' });
    expect(read.deny).toEqual(['/home/ada']);
    expect(read.allow).toEqual(
      expect.arrayContaining(['/claude', '/home/ada/w', '/tmp/x', '/home/ada/config']),
    );
    expect(write.allow).not.toContain('/home/ada/w');
  });
  it('lets the implementer write the worktree, except Git data', () => {
    const { write } = claudeSandbox({ ...base, access: 'workspace-write' });
    expect(write.allow).toContain('/home/ada/w');
    expect(write.deny).toEqual(['/home/ada/w/.git']);
  });
  it('knows where Claude keeps its files without a setting', () => {
    const { write } = claudeSandbox({ ...base, env: { HOME: '/h' }, access: 'read-only' });
    expect(write.allow).toEqual(expect.arrayContaining(['/h/.claude', '/h/.claude.json']));
  });
});

it('a test cannot find the real program', () => {
  expect(() => findClaude()).toThrow('disabled');
});
