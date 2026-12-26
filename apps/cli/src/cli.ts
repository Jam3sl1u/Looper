import {
  ConfigError,
  EngineError,
  RuntimeError,
  StartError,
  WorkspaceError,
} from '@reviewloop/runtime';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { doctor } from './commands/doctor.js';
import { resume, start } from './commands/start.js';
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
      --json                  Print the result as JSON

  resume <job> [--json]
      Continue a job that was stopped, paused or rate limited.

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
} as const;

class UsageError extends Error {}

function parse<const T extends NonNullable<ParseArgsConfig['options']>>(
  args: readonly string[],
  options: T,
) {
  try {
    return parseArgs({ args: [...args], allowPositionals: true, options });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : 'wrong arguments');
  }
}

function parseCount(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (!/^[1-9]\d{0,3}$/.test(text)) {
    throw new UsageError('--max-iterations must be a number from 1.');
  }
  return Number(text);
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
      maxIterations: parseCount(values['max-iterations']),
      supersedes: values.supersedes,
      acceptDataNotice: values['accept-data-notice'] === true,
      acceptNoChecks: values['accept-no-checks'] === true,
      json: values.json === true,
    });
  }
  if (command === 'resume') {
    const { values, positionals } = parse(args, JSON_FLAG);
    const [jobId, ...rest] = positionals;
    if (jobId === undefined || rest.length > 0) throw new UsageError('resume takes one job ID.');
    return resume(context, { jobId, json: values.json === true });
  }
  throw new UsageError(
    command === undefined ? 'A command is missing.' : `Unknown command: ${command}`,
  );
}

/** The exit code of an error that the user can do something about, or null. */
function exitCodeOfError(error: unknown): number | null {
  if (error instanceof StartError) return error.code === 'NOT_ACCEPTED' ? 4 : 2;
  if (error instanceof RuntimeError) return error.code === 'ALREADY_RUNNING' ? 5 : 2;
  if (error instanceof EngineError) return error.code === 'ILLEGAL_TRANSITION' ? 5 : 2;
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
