import type { AgentRunRequest } from '@reviewloop/core/ports';
import { globProblem, resolveInside } from '@reviewloop/security';
import { z } from 'zod';

/** Claude Code adds this one itself. It carries the report. */
export const REPORT_TOOL = 'StructuredOutput';

const READING = ['Read', 'Glob', 'Grep'] as const;
const WRITING = ['Edit', 'Write'] as const;

export const toolsFor = (access: AgentRunRequest['access']): string[] =>
  access === 'read-only' ? [...READING] : [...READING, ...WRITING];

export type ToolDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

const FileInput = z.looseObject({ file_path: z.string() });
const GlobInput = z.looseObject({ pattern: z.string(), path: z.string().optional() });
const GrepInput = z.looseObject({ glob: z.string().optional(), path: z.string().optional() });

/**
 * Decides about every use of a tool by the agent. What is not clearly allowed is denied, so a tool
 * that a new version adds does nothing.
 */
export function createToolPolicy(options: {
  readonly workspace: string;
  readonly access: AgentRunRequest['access'];
}): (tool: string, input: unknown) => ToolDecision {
  const { workspace } = options;
  const allowed = new Set([...toolsFor(options.access), REPORT_TOOL]);
  const deny = (reason: string): ToolDecision => ({ allowed: false, reason });

  function checkPath(path: string): ToolDecision {
    // Claude Code expands this one.
    if (path.trimStart().startsWith('~')) return deny('the path is outside the repository');
    const result = resolveInside(workspace, path);
    return result.ok ? { allowed: true } : deny(result.reason);
  }
  function checkSearch(path: string | undefined, glob: string | undefined): ToolDecision {
    const problem = glob === undefined ? null : globProblem(glob);
    return problem === null ? checkPath(path ?? '.') : deny(problem);
  }

  return (tool, input) => {
    if (!allowed.has(tool)) return deny(`the tool ${tool} is not available`);
    if (tool === REPORT_TOOL) return { allowed: true };
    const invalid = deny('the input of the tool is not understood');
    if (tool === 'Glob') {
      const glob = GlobInput.safeParse(input);
      return glob.success ? checkSearch(glob.data.path, glob.data.pattern) : invalid;
    }
    if (tool === 'Grep') {
      const grep = GrepInput.safeParse(input);
      return grep.success ? checkSearch(grep.data.path, grep.data.glob) : invalid;
    }
    const file = FileInput.safeParse(input);
    return file.success ? checkPath(file.data.file_path) : invalid;
  };
}
