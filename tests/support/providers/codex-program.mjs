// Stands in for the Codex program: answers from a plan and records how it was called.
// Usage: node codex-program.mjs <plan.json> <arguments of Codex...>
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import process from 'node:process';
import { setInterval } from 'node:timers';

const [planFile, ...args] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planFile, 'utf8'));
const log = `${planFile}.log`;
const print = (text) => process.stdout.write(`${text}\n`);

if (args[0] === '--version') print('codex-cli 0.180.0');
else if (args[0] === 'login') {
  // The real program uses stderr for this.
  process.stderr.write(`${plan.login ?? 'Logged in using ChatGPT'}\n`);
  process.exitCode = plan.loginExit ?? 0;
} else if (args[0] === 'debug') {
  const effort = (name) => ({ effort: name, description: '' });
  const levels = ['low', 'medium', 'high', 'xhigh'].map(effort);
  const models = (plan.models ?? ['gpt-test']).map((slug) => ({
    slug,
    supported_reasoning_levels: levels,
    more: 1,
  }));
  print(plan.modelsText ?? JSON.stringify({ models }));
} else if (args.includes('--help')) print('  --effort <EFFORT>');
else {
  const stdin = readFileSync(0, 'utf8');
  let nth = 0;
  try {
    nth = readFileSync(log, 'utf8').trim().split('\n').length;
  } catch {
    // The first call.
  }
  const schemaFile = args[args.indexOf('--output-schema') + 1];
  const schema = args.includes('--output-schema') ? JSON.parse(readFileSync(schemaFile)) : null;
  const step = plan.runs[Math.min(nth, plan.runs.length - 1)];
  let child;
  if (step.hang) {
    process.on('SIGTERM', () => undefined);
    child = spawn('sleep', ['60'], { stdio: 'ignore' });
  }
  const call = { args, stdin, schema, env: process.env, pids: [process.pid, child?.pid ?? 0] };
  appendFileSync(log, `${JSON.stringify(call)}\n`);
  for (const line of step.lines) print(typeof line === 'string' ? line : JSON.stringify(line));
  if (step.stderr) process.stderr.write(step.stderr);
  if (step.hang) setInterval(() => undefined, 1000);
  else process.exitCode = step.exit ?? 0;
}
