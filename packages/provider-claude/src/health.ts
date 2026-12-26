import { query } from '@anthropic-ai/claude-agent-sdk';
import type { ProviderCapabilities, ProviderHealth } from '@reviewloop/contracts';
import { Effort } from '@reviewloop/contracts';
import { ProviderError } from '@reviewloop/core/ports';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { z } from 'zod';
import { ISOLATION } from './settings.js';

export const CAPABILITIES: ProviderCapabilities = {
  structuredOutput: true,
  resume: true,
  approvalCallback: true,
  reportsServedModel: true,
  reportsRateLimitReset: true,
  reportsUsage: true,
};

const AuthStatus = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().optional(),
  apiProvider: z.string().optional(),
});
const KILL_AFTER_MS = 3000;
type Problems = ProviderHealth['problems'];
type Login = Pick<ProviderHealth, 'login' | 'billingMode'> & { readonly problems: Problems };

/** Only values that we know count. A new one must stop the job, not be guessed. */
export function parseAuthStatus(stdout: string): Login {
  const ambiguous = (message: string): Login => ({
    login: 'AMBIGUOUS',
    billingMode: null,
    problems: [{ message, remedy: 'Run "claude auth status" and check how Claude is logged in' }],
  });
  let status: z.infer<typeof AuthStatus>;
  try {
    status = AuthStatus.parse(JSON.parse(stdout));
  } catch {
    return ambiguous('its login status cannot be read');
  }
  if (!status.loggedIn) return { login: 'LOGGED_OUT', billingMode: null, problems: [] };
  const { authMethod = 'none', apiProvider = 'none' } = status;
  if (apiProvider === 'firstParty') {
    if (authMethod === 'claude.ai') {
      return { login: 'LOGGED_IN', billingMode: 'subscription', problems: [] };
    }
    if (authMethod === 'api_key') {
      return { login: 'LOGGED_IN', billingMode: 'apiKey', problems: [] };
    }
  }
  const shown = `${authMethod}, ${apiProvider}`.replace(/[^\w ,.-]/g, '?').slice(0, 80);
  return ambiguous(`unknown kind of login (${shown})`);
}

function ask(
  program: string,
  args: readonly string[],
  env: Record<string, string>,
  signal: AbortSignal,
): Promise<{ readonly ok: boolean; readonly stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { env, signal, killSignal: 'SIGKILL' }, (error, stdout) => {
      if (signal.aborted) reject(new ProviderError('CANCELLED', 'the health check was stopped'));
      else resolve({ ok: error === null, stdout });
    });
  });
}

/** Asks first: Claude may be writing its settings, which are also the user's. */
async function end(child: ChildProcess | undefined): Promise<void> {
  if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
  await ended;
  clearTimeout(force);
}

/** Starts Claude without a prompt, so that no model is called, and asks for the models. */
async function listModels(
  program: string,
  env: Record<string, string>,
  cwd: string,
  signal: AbortSignal,
): Promise<ProviderHealth['models']> {
  const abortController = new AbortController();
  let child: ChildProcess | undefined;
  const stop = (): void => {
    abortController.abort();
  };
  signal.addEventListener('abort', stop, { once: true });
  async function* nothing() {
    await new Promise((resolve) => {
      abortController.signal.addEventListener('abort', resolve, { once: true });
    });
    yield* [];
  }
  try {
    const session = query({
      prompt: nothing(),
      options: {
        ...ISOLATION,
        abortController,
        cwd,
        env,
        tools: [],
        persistSession: false,
        pathToClaudeCodeExecutable: program,
        spawnClaudeCodeProcess: ({ command, args, cwd: directory, env: complete }) => {
          const started = spawn(command, args, {
            cwd: directory,
            env: complete,
            stdio: ['pipe', 'pipe', 'ignore'],
          });
          child = started;
          return started;
        },
      },
    });
    const models = await session.supportedModels();
    return models.flatMap((model) => {
      const efforts = (model.supportedEffortLevels ?? []).flatMap((effort) => {
        const known = Effort.safeParse(effort);
        return known.success ? [known.data] : [];
      });
      // An alias such as "opus", and the model it stands for.
      return [...new Set([model.value, model.resolvedModel ?? model.value])].map((id) => ({
        id,
        efforts,
      }));
    });
  } catch {
    return null;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    await end(child);
  }
}

export async function checkClaude(options: {
  readonly program: string;
  readonly env: Record<string, string>;
  /** Any directory. Nothing in it is read. */
  readonly cwd: string;
  readonly now: number;
  readonly signal: AbortSignal;
}): Promise<ProviderHealth> {
  const { program, env, cwd, now, signal } = options;
  const [version, status] = await Promise.all([
    ask(program, ['--version'], env, signal),
    ask(program, ['auth', 'status'], env, signal),
  ]);
  const { problems, ...login } = parseAuthStatus(status.stdout);
  const models = login.login === 'LOGGED_IN' ? await listModels(program, env, cwd, signal) : null;
  if (signal.aborted) throw new ProviderError('CANCELLED', 'the health check was stopped');
  return {
    provider: 'claude',
    installed: version.ok,
    version: /(\d+\.\d+\.\d+\S*)/.exec(version.stdout)?.[1] ?? null,
    ...login,
    models,
    capabilities: CAPABILITIES,
    problems: version.ok
      ? problems
      : [{ message: 'the program does not start', remedy: 'Install ReviewLoop again' }],
    checkedAt: now,
  };
}
