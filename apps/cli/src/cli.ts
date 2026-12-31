import {
  ConfigError,
  EngineError,
  RuntimeError,
  StartError,
  WorkspaceError,
} from '@reviewloop/runtime';
import { named, parse, parseCount, UsageError } from './args.js';
import { doctor } from './commands/doctor.js';
import * as jobs from './commands/jobs.js';
import { start } from './commands/start.js';
import type { CommandContext } from './context.js';
import { plain } from './text.js';

const USAGE = `Usage: reviewloop <command>

  doctor [--json]
      Check logins, models, sandbox and configuration. Calls no model.

  start [options]
      Review a branch, fix what is found and repeat until it is ready. Works on a copy: your files,
      index and branches stay as they are.
      --repo <path>           Repository. Default: the current directory
      --source <ref>          What to review. Default: the branch that is checked out
      --base <ref>            What it will be merged into. Default: the main branch
      --profile <name>        Models and limits, such as standard, quick or deep
      --max-iterations <n>    At most this many rounds of fixes
      --supersedes <job>      Cancel this job, because the new one replaces it
      --accept-data-notice    Accept that code is sent to OpenAI and Anthropic
      --accept-no-checks      Accept a review without tests or a build
      --accept-command <hash> Run a command that the repository proposes. start shows the hash
      --json                  Print the result as JSON

  jobs list                   The newest jobs
  jobs status <job>           State, findings, checks and what to do next
  jobs questions <job>        Open questions
  jobs answer <job> <question> --choice <id> | --answer <text>
  jobs approve <job> <approval> [--reason <text>] [--subject <hash>]
      Shows what it is about and asks. Without a terminal, --subject repeats the hash that was shown.
  jobs deny <job> <approval> [--reason <text>]
  jobs resume <job> [options]
      Continue a job that was stopped, paused, rate limited or blocked.
      --guidance <text>       Try again, with this advice for the model
      --raise-limit <n>       New value of the limit that stopped it. Minutes, if it is a time
      --allow-overage         Pay beyond your plan
      --discard-partial-work  Give up files that nobody can account for. A copy is kept
  jobs accept <job>           Close a ready job
  jobs cancel <job>
      Each of these takes --json.

Exit codes: 0 ready, 1 unexpected error, 2 wrong use, 4 needs you, 5 conflict, 6 failed or
cancelled, 7 doctor found a problem.
`;

const JSON_FLAG = { json: { type: 'boolean' } } as const;
const START_FLAGS = {
  ...JSON_FLAG,
  repo: { type: 'string' },
  source: { type: 'string' },
  base: { type: 'string' },
  profile: { type: 'string' },
  'max-iterations': { type: 'string' },
  supersedes: { type: 'string' },
  'accept-data-notice': { type: 'boolean' },
  'accept-no-checks': { type: 'boolean' },
  'accept-command': { type: 'string', multiple: true },
} as const;

const RESUME_FLAGS = {
  ...JSON_FLAG,
  guidance: { type: 'string' },
  'raise-limit': { type: 'string' },
  'allow-overage': { type: 'boolean' },
  'discard-partial-work': { type: 'boolean' },
} as const;
const ANSWER_FLAGS = {
  ...JSON_FLAG,
  choice: { type: 'string' },
  answer: { type: 'string' },
} as const;
const DECIDE_FLAGS = {
  ...JSON_FLAG,
  subject: { type: 'string' },
  reason: { type: 'string' },
} as const;

/** Commands that take a job and nothing else. */
const SIMPLE = new Map([
  ['status', jobs.status],
  ['questions', jobs.questions],
  ['cancel', jobs.cancel],
  ['accept', jobs.accept],
]);

function runJobs(args: readonly string[], context: CommandContext): Promise<number> {
  const [command = '', ...rest] = args;
  if (command === 'list') {
    const { values, positionals } = parse(rest, JSON_FLAG);
    named('jobs list', positionals, []);
    return jobs.list(context, values.json === true);
  }
  if (command === 'answer') {
    const { values, positionals } = parse(rest, ANSWER_FLAGS);
    const { job, question } = named('jobs answer', positionals, ['job', 'question']);
    const { choice, answer: text, json } = values;
    return jobs.answer(context, job, question, { choice, text, json: json === true });
  }
  if (command === 'approve' || command === 'deny') {
    const { values, positionals } = parse(rest, DECIDE_FLAGS);
    const { job, approval } = named(`jobs ${command}`, positionals, ['job', 'approval']);
    return jobs.decide(context, job, approval, {
      decision: command === 'approve' ? 'GRANT' : 'DENY',
      subject: values.subject,
      reason: values.reason,
      json: values.json === true,
    });
  }
  if (command === 'resume') {
    const { values, positionals } = parse(rest, RESUME_FLAGS);
    const { job } = named('jobs resume', positionals, ['job']);
    return jobs.resume(context, job, {
      guidance: values.guidance,
      raiseLimit: parseCount('--raise-limit', values['raise-limit']),
      allowOverage: values['allow-overage'] === true,
      discardPartialWork: values['discard-partial-work'] === true,
      json: values.json === true,
    });
  }
  const simple = SIMPLE.get(command);
  if (!simple) throw new UsageError(`Unknown command: jobs ${command}`.trimEnd());
  const { values, positionals } = parse(rest, JSON_FLAG);
  const { job } = named(`jobs ${command}`, positionals, ['job']);
  return simple(context, job, values.json === true);
}

function run(command: string | undefined, args: string[], context: CommandContext) {
  if (command === 'doctor') {
    const { values, positionals } = parse(args, JSON_FLAG);
    if (positionals.length > 0) throw new UsageError('doctor takes no arguments.');
    return doctor(context, { json: values.json === true });
  }
  if (command === 'start') {
    const { values, positionals } = parse(args, START_FLAGS);
    if (positionals.length > 0) throw new UsageError('start takes only options.');
    return start(context, {
      repo: values.repo,
      source: values.source,
      base: values.base,
      profile: values.profile,
      maxIterations: parseCount('--max-iterations', values['max-iterations']),
      supersedes: values.supersedes,
      acceptDataNotice: values['accept-data-notice'] === true,
      acceptNoChecks: values['accept-no-checks'] === true,
      acceptCommands: values['accept-command'] ?? [],
      json: values.json === true,
    });
  }
  if (command === 'jobs') return runJobs(args, context);
  throw new UsageError(
    command === undefined ? 'A command is missing.' : `Unknown command: ${command}`,
  );
}

/** The job is not, or no longer, in the state that the command is for. */
const CONFLICTS: ReadonlySet<string> = new Set([
  'ILLEGAL_TRANSITION',
  'ALREADY_ANSWERED',
  'ALREADY_DECIDED',
  'SUBJECT_CHANGED',
]);

/** The exit code of an error that the user can do something about, or null. */
function exitCodeOfError(error: unknown): number | null {
  if (error instanceof StartError) return error.code === 'NOT_ACCEPTED' ? 4 : 2;
  if (error instanceof RuntimeError) return error.code === 'ALREADY_RUNNING' ? 5 : 2;
  if (error instanceof EngineError) return CONFLICTS.has(error.code) ? 5 : 2;
  return error instanceof ConfigError || error instanceof WorkspaceError ? 2 : null;
}

/** Runs one command and returns the exit code. Codes: section 16 of the technical design. */
export async function runCli(args: readonly string[], context: CommandContext): Promise<number> {
  const { stdout, stderr, signal } = context;
  const end = args.indexOf('--');
  const flags = end < 0 ? args : args.slice(0, end);
  if (flags.includes('--help') || flags.includes('-h')) {
    stdout(USAGE);
    return 0;
  }
  const [command, ...rest] = args;
  try {
    return await run(command, rest, context);
  } catch (error) {
    if (error instanceof UsageError) {
      stderr(`${plain(error.message)}\n\n${USAGE}`);
      return 2;
    }
    if (signal.aborted) {
      stderr('Stopped.\n');
      return 6;
    }
    const code = exitCodeOfError(error);
    if (code === null) throw error;
    const message = error instanceof Error ? error.message : '';
    stderr(`${message.split('\n').map(plain).join('\n')}\n`);
    return code;
  }
}
