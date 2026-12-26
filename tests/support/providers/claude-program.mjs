// Stands in for the Claude program: speaks its line protocol from a plan, and records how it was
// called. Usage: node claude-program.mjs <plan.json> <arguments of Claude...>
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { setInterval } from 'node:timers';

const [planFile, ...args] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planFile, 'utf8'));
const log = `${planFile}.log`;
const print = (value) =>
  process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
const after = (name) => {
  const at = args.indexOf(name);
  if (at >= 0) return args[at + 1];
  return args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
};

if (args[0] === '--version') print('2.1.357 (Claude Code)');
else if (args[0] === 'auth') {
  print(plan.auth ?? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' });
} else {
  let hookId;
  let answered = () => undefined;
  let nth = 0;

  const models = (plan.models ?? ['claude-test']).map((id) => ({
    value: id === 'claude-test' ? 'test' : id,
    resolvedModel: id,
    displayName: id,
    description: '',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'max'],
  }));

  /** Asks the hook, as Claude does before each use of a tool, and then uses it if allowed. */
  async function useTool({ name, input }) {
    print({
      type: 'control_request',
      request_id: `hook-${++nth}`,
      request: {
        subtype: 'hook_callback',
        callback_id: hookId,
        tool_use_id: 't',
        input: { hook_event_name: 'PreToolUse', tool_name: name, tool_input: input },
      },
    });
    const answer = await new Promise((resolve) => (answered = resolve));
    const allowed = answer?.hookSpecificOutput?.permissionDecision === 'allow';
    if (allowed && name === 'Write') writeFileSync(input.file_path, input.content);
    if (allowed && name === 'Edit') {
      const text = readFileSync(input.file_path, 'utf8');
      writeFileSync(
        input.file_path,
        text.replace(input.old_string, () => input.new_string),
      );
    }
    return allowed;
  }

  async function run(prompt) {
    let calls = 0;
    try {
      calls = readFileSync(log, 'utf8').trim().split('\n').length;
    } catch {
      // The first call.
    }
    const step = plan.runs[Math.min(calls, plan.runs.length - 1)];
    let child;
    if (step.hang) {
      process.on('SIGTERM', () => undefined);
      child = spawn('sleep', ['60'], { stdio: 'ignore' });
    }
    const tools = [];
    const session = 'session-1';
    const send = (message) => print({ uuid: 'u', session_id: session, ...message });
    const listed = (after('--tools') ?? '').split(',').filter((tool) => tool !== '');
    const record = () =>
      appendFileSync(
        log,
        `${JSON.stringify({ args, prompt, system, env: process.env, tools, pids: [process.pid, child?.pid ?? 0] })}\n`,
      );
    if (!step.useTools) record();
    if (!step.noInit) {
      send({
        type: 'system',
        subtype: 'init',
        apiKeySource: process.env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : 'none',
        claude_code_version: '2.1.357',
        cwd: process.cwd(),
        tools: [...listed, 'StructuredOutput'],
        mcp_servers: [],
        model: after('--model'),
        permissionMode: after('--permission-mode'),
        slash_commands: [],
        output_style: 'default',
        skills: [],
        plugins: [],
        ...step.init,
      });
    }
    for (const tool of step.useTools ?? []) tools.push(await useTool(tool));
    if (step.useTools) record();
    for (const message of step.messages) {
      if (typeof message === 'string') print(message);
      // The plan does not have to know the model.
      else send(JSON.parse(JSON.stringify(message).replaceAll('$MODEL', after('--model') ?? '')));
    }
    if (step.stderr) process.stderr.write(step.stderr);
    if (step.hang) setInterval(() => undefined, 1000);
    else process.exit(step.exit ?? 0);
  }

  let system;
  createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.type === 'control_response') answered(message.response.response);
    else if (message.type === 'user') {
      const { content } = message.message;
      void run(typeof content === 'string' ? content : content.map(({ text }) => text).join(''));
    } else if (message.type === 'control_request') {
      const { request, request_id } = message;
      if (request.subtype === 'initialize') {
        if (plan.recordPid) writeFileSync(`${planFile}.pid`, `${process.pid}`);
        hookId = request.hooks?.PreToolUse?.[0]?.hookCallbackIds?.[0];
        system = request.systemPrompt;
      }
      const response = {
        commands: [],
        agents: [],
        output_style: 'default',
        available_output_styles: [],
        models,
        hook_on_failure_supported: true,
        account: { apiProvider: 'firstParty' },
        ...plan.initialize,
      };
      print({
        type: 'control_response',
        response: { subtype: 'success', request_id, response },
      });
    }
  });
}
