import { parseArgs } from 'node:util';
import { doctor } from './commands/doctor.js';
import type { CommandContext } from './context.js';

const USAGE = `Usage: reviewloop <command>

  doctor [--json]   Check logins, models, sandbox and configuration. Calls no model.
`;

/** Runs one command and returns the exit code. Codes: section 16 of the technical design. */
export async function runCli(args: readonly string[], context: CommandContext): Promise<number> {
  const usage = (message: string): number => {
    context.stderr(`${message}\n\n${USAGE}`);
    return 2;
  };
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (error) {
    return usage(error instanceof Error ? error.message : 'wrong arguments');
  }
  const { values, positionals } = parsed;
  if (values.help === true) {
    context.stdout(USAGE);
    return 0;
  }
  const [command, ...rest] = positionals;
  if (command === undefined) return usage('A command is missing.');
  if (command !== 'doctor') return usage(`Unknown command: ${command}`);
  if (rest.length > 0) return usage('doctor takes no arguments.');
  try {
    return await doctor(context, { json: values.json === true });
  } catch (error) {
    if (context.signal.aborted) {
      context.stderr('Stopped.\n');
      return 6;
    }
    throw error;
  }
}
