import { createClaudeAdapter } from '@reviewloop/provider-claude';
import { createCodexAdapter } from '@reviewloop/provider-codex';
import type { ProviderAdapter } from '@reviewloop/core/ports';
import type { FakeCall, FakeScript } from '@reviewloop/provider-fake';
import type { AgentRole } from '@reviewloop/contracts';
import { cpSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmpDir } from '../tmp-dir.js';
import {
  claudeAnswer,
  type ClaudePlan,
  type ClaudeRun,
  makeClaudeProgram,
  makeOpenSandbox,
  type ToolUse,
} from './claude.js';
import { codexAnswer, type CodexPlan, type CodexRun, makeCodexProgram } from './codex.js';

export interface RealProviderOptions {
  /** What a good agent answers. */
  readonly script: FakeScript;
  /** Something else that the program does for a role. */
  readonly instead?: Partial<Record<AgentRole, CodexRun | ClaudeRun>>;
  readonly codex?: CodexPlan;
  readonly claude?: ClaudePlan;
}

const filesOf = (dir: string): Map<string, string> =>
  new Map(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
      .map((path) => [path, readFileSync(join(dir, path), 'utf8')]),
  );

/**
 * The real adapters, with programs that act as `script` says. The programs know nothing of the
 * engine: before each run, they are told what to print.
 */
export function makeRealProviders(options: RealProviderOptions) {
  const codexProgram = makeCodexProgram(options.codex);
  const claudeProgram = makeClaudeProgram(options.claude);
  const common = {
    env: { PATH: process.env['PATH'], HOME: makeTmpDir() },
    redact: String,
    now: () => 0,
    killAfterMs: 200,
  };
  const codex = createCodexAdapter({ ...common, program: codexProgram.program });
  const claude = createClaudeAdapter({
    ...common,
    program: claudeProgram.program,
    sandbox: makeOpenSandbox(),
  });
  const roles: AgentRole[] = [];

  /** The report, and the edits as uses of a tool, which the hook must allow. */
  async function goodAnswer(call: FakeCall): Promise<{ output: unknown; tools: ToolUse[] }> {
    const copy = join(makeTmpDir(), 'copy');
    cpSync(call.request.workspace, copy, { recursive: true });
    const step = await options.script({ ...call, request: { ...call.request, workspace: copy } });
    if (step.answer === 'hang' || 'error' in step.answer) throw new Error('use `instead`');
    const before = filesOf(copy);
    await step.edit?.(copy);
    const tools = [...filesOf(copy)]
      .filter(([path, content]) => before.get(path) !== content)
      .map(([file_path, content]) => ({ name: 'Write', input: { file_path, content } }));
    return { output: step.answer.output, tools };
  }

  const told = (adapter: ProviderAdapter): ProviderAdapter => ({
    ...adapter,
    async run(request, sink, signal) {
      const { role } = request;
      roles.push(role);
      const nth = roles.filter((other) => other === role).length;
      const special = options.instead?.[role];
      const { output, tools } = await goodAnswer({ request, nth });
      if (adapter.id === 'codex') {
        codexProgram.setRun((special as CodexRun | undefined) ?? codexAnswer(output));
      } else {
        claudeProgram.setRun((special as ClaudeRun | undefined) ?? claudeAnswer(output, tools));
      }
      return adapter.run(request, sink, signal);
    },
  });
  return {
    providers: { codex: told(codex), claude: told(claude) },
    /** Which role was run by which adapter is decided by the configuration. */
    roles,
    codexCalls: codexProgram.calls,
    claudeCalls: claudeProgram.calls,
  };
}
