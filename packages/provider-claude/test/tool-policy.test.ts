import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { createToolPolicy, policyHook, type ToolDecision } from '../src/index.js';

let repo = '';
let planner: (tool: string, input: unknown) => ToolDecision;
let implementer: typeof planner;
beforeEach(() => {
  const dir = makeTmpDir();
  repo = join(dir, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.git'), 'gitdir: elsewhere');
  writeFileSync(join(dir, 'secret'), 'secret');
  symlinkSync(join(dir, 'secret'), join(repo, 'link'));
  planner = createToolPolicy({ workspace: repo, access: 'read-only' });
  implementer = createToolPolicy({ workspace: repo, access: 'workspace-write' });
});

describe('the tool policy', () => {
  it.each<[string, unknown]>([
    ['Read', { file_path: 'src/a.ts' }],
    ['Glob', { pattern: '**/*.ts' }],
    ['Glob', { pattern: '*', path: 'src' }],
    ['Grep', { pattern: '../|/etc' }],
    ['Grep', { pattern: 'x', path: 'src', glob: '*.{ts,tsx}' }],
    ['StructuredOutput', { anything: '/etc' }],
  ])('allows %s with %j', (tool, input) => {
    expect(planner(tool, input)).toEqual({ allowed: true });
    expect(implementer(tool, input)).toEqual({ allowed: true });
  });

  it('allows writing only to the implementer', () => {
    const edit = { file_path: join(repo, 'src/new.ts') };
    for (const tool of ['Edit', 'Write']) {
      expect(implementer(tool, edit)).toEqual({ allowed: true });
      expect(planner(tool, edit).allowed).toBe(false);
    }
  });

  it.each<[string, unknown]>([
    ['Read', { file_path: '/etc/passwd' }],
    ['Read', { file_path: '../secret' }],
    ['Read', { file_path: 'link' }],
    ['Read', { file_path: '~/.ssh/id_rsa' }],
    ['Read', { file_path: '.git' }],
    ['Read', { path: 'src/a.ts' }],
    ['Read', null],
    ['Write', { file_path: '.git/hooks/pre-commit' }],
    ['Write', { file_path: 'link' }],
    ['Edit', { file_path: '../secret' }],
    ['Glob', { pattern: '../*' }],
    ['Glob', { pattern: '/etc/*' }],
    ['Glob', { pattern: '*', path: '/etc' }],
    ['Glob', { path: 'src' }],
    ['Grep', { pattern: 'x', path: '..' }],
    ['Grep', { pattern: 'x', glob: '../*' }],
    ['Grep', { pattern: 'x', path: 7 }],
    ['Bash', { command: 'ls' }],
    ['WebFetch', { url: 'https://example.com' }],
    ['Task', {}],
    ['mcp__files__read', { file_path: 'src/a.ts' }],
    ['read', { file_path: 'src/a.ts' }],
  ])('denies %s with %j', (tool, input) => {
    expect(implementer(tool, input).allowed).toBe(false);
  });
});

describe('the hook', () => {
  const use = (tool_name: string, tool_input: unknown) =>
    ({ hook_event_name: 'PreToolUse', tool_name, tool_input }) as HookInput;
  const call = async (decide: typeof planner, input: HookInput) => {
    const denied: string[] = [];
    const hook = policyHook(decide, (tool, reason) => denied.push(`${tool}: ${reason}`));
    const output = await hook(input, undefined, { signal: new AbortController().signal });
    return { output, denied };
  };

  it('allows, or denies with a reason and reports it', async () => {
    expect(await call(planner, use('Read', { file_path: 'src/a.ts' }))).toEqual({
      output: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } },
      denied: [],
    });
    expect(await call(planner, use('Bash', {}))).toMatchObject({
      output: {
        hookSpecificOutput: {
          permissionDecision: 'deny',
          permissionDecisionReason: 'the tool Bash is not available',
        },
      },
      denied: ['Bash: the tool Bash is not available'],
    });
  });

  it('denies when the check itself fails, or when asked about something else', async () => {
    const broken = () => {
      throw new Error('disk');
    };
    const deny = { hookSpecificOutput: { permissionDecision: 'deny' } };
    expect((await call(broken, use('Read', {}))).output).toMatchObject(deny);
    const other = { hook_event_name: 'Stop' } as HookInput;
    expect((await call(planner, other)).output).toMatchObject(deny);
  });
});
