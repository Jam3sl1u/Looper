import {
  type BillingMode,
  Effort,
  type ProviderCapabilities,
  type ProviderHealth,
} from '@reviewloop/contracts';
import { ProviderError } from '@reviewloop/core/ports';
import type { Environment } from '@reviewloop/security';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { CodexProgram } from './program.js';

export const CAPABILITIES: ProviderCapabilities = {
  structuredOutput: true,
  resume: true,
  approvalCallback: false,
  reportsServedModel: false,
  reportsRateLimitReset: false,
  reportsUsage: true,
};

const ModelList = z.object({
  models: z.array(
    z.object({
      slug: z.string().min(1),
      supported_reasoning_levels: z.array(z.object({ effort: z.string() })),
    }),
  ),
});

interface Output {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Asks the program something that involves no model. */
function ask(
  program: CodexProgram,
  args: readonly string[],
  env: Record<string, string>,
  signal: AbortSignal,
): Promise<Output> {
  const [file = '', ...first] = program.command;
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...first, ...args],
      { env, signal, maxBuffer: 16 * 1024 * 1024, killSignal: 'SIGKILL' },
      (error, stdout, stderr) => {
        if (signal.aborted) reject(new ProviderError('CANCELLED', 'the health check was stopped'));
        else {
          const code = error === null ? 0 : error.code;
          resolve({ exitCode: typeof code === 'number' ? code : null, stdout, stderr });
        }
      },
    );
  });
}

type Login = Pick<ProviderHealth, 'login' | 'billingMode'>;

/** Only wording that we know counts. New wording must stop the job, not be guessed. */
export function parseLogin({ exitCode, stdout, stderr }: Output): Login {
  const lines = `${stdout}\n${stderr}`.split('\n').map((line) => line.trim());
  const says = (pattern: RegExp) => lines.some((line) => pattern.test(line));
  const plan = says(/^Logged in using ChatGPT$/);
  const key = says(/^(API key configured|Logged in using an API key)( - .*)?$/);
  const none = says(/^Not logged in$/);
  if (exitCode === 0 && plan && !key && !none) {
    return { login: 'LOGGED_IN', billingMode: 'subscription' };
  }
  if (exitCode === 0 && key && !plan && !none) return { login: 'LOGGED_IN', billingMode: 'apiKey' };
  if (none && !plan && !key) return { login: 'LOGGED_OUT', billingMode: null };
  return { login: 'AMBIGUOUS', billingMode: null };
}

export function parseModels(stdout: string): ProviderHealth['models'] {
  try {
    return ModelList.parse(JSON.parse(stdout)).models.map((model) => ({
      id: model.slug,
      efforts: model.supported_reasoning_levels.flatMap(({ effort }) => {
        const known = Effort.safeParse(effort);
        return known.success ? [known.data] : [];
      }),
    }));
  } catch {
    return null;
  }
}

export async function checkCodex(options: {
  readonly program: CodexProgram;
  readonly env: Record<string, string>;
  readonly configured: BillingMode;
  readonly source: Environment;
  readonly now: number;
  readonly signal: AbortSignal;
}): Promise<ProviderHealth> {
  const { program, env, configured, source, now, signal } = options;
  const [version, status, list] = await Promise.all([
    ask(program, ['--version'], env, signal),
    ask(program, ['login', 'status'], env, signal),
    ask(program, ['debug', 'models'], env, signal),
  ]);
  // A key in the environment wins over the stored login, and `login status` does not show it.
  const login: Login =
    configured === 'apiKey' && (source['CODEX_API_KEY'] ?? '') !== ''
      ? { login: 'LOGGED_IN', billingMode: 'apiKey' }
      : parseLogin(status);
  const models = parseModels(list.stdout);
  return {
    provider: 'codex',
    installed: version.exitCode === 0,
    version: /(\d+\.\d+\.\d+\S*)/.exec(version.stdout)?.[1] ?? null,
    ...login,
    models,
    capabilities: CAPABILITIES,
    problems: [
      ...(version.exitCode === 0
        ? []
        : [{ message: 'the program does not start', remedy: 'Install ReviewLoop again' }]),
      ...(models === null
        ? [
            {
              message: 'the list of models cannot be read',
              remedy: 'Check the model name yourself',
            },
          ]
        : []),
    ],
    checkedAt: now,
  };
}
