import {
  ConfigError,
  type EffectiveConfig,
  loadConfig,
  loadPrompts,
  resolveAppPaths,
} from '@reviewloop/config';
import type { ReasonCode } from '@reviewloop/contracts';
import { healthProblem } from '@reviewloop/core';
import { type ProviderAdapter, ProviderError } from '@reviewloop/core/ports';
import {
  billingVariables,
  type Environment,
  probeSandbox,
  type SandboxRunner,
} from '@reviewloop/security';
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DoctorItem {
  readonly name: string;
  readonly status: 'ok' | 'warning' | 'failed';
  readonly message: string;
  /** What to do about it. Null if all is well. */
  readonly remedy: string | null;
}
export interface DoctorReport {
  /** False if anything failed. Warnings do not count. */
  readonly ok: boolean;
  readonly items: readonly DoctorItem[];
}

export interface DoctorDeps {
  readonly platform: NodeJS.Platform;
  readonly nodeVersion: string;
  readonly home: string;
  readonly env: Environment;
  readonly providers: Readonly<Record<'codex' | 'claude', ProviderAdapter>>;
  readonly sandbox: SandboxRunner;
  readonly redact: (text: string) => string;
}

const NAMES = { codex: 'Codex', claude: 'Claude' } as const;
const LOGIN = { codex: 'codex login', claude: 'claude auth login' } as const;
const MIN_GIT = [2, 34] as const;

const ok = (name: string, message: string): DoctorItem => ({
  name,
  status: 'ok',
  message,
  remedy: null,
});
const failed = (name: string, message: string, remedy: string): DoctorItem => ({
  name,
  status: 'failed',
  message,
  remedy,
});

function checkNode(version: string): DoctorItem {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major === 24 || (major === 22 && minor >= 13)
    ? ok('Node.js', version)
    : failed('Node.js', `${version} is not supported`, 'Install Node.js 24, or 22.13 or later');
}

async function checkGit(env: Environment, signal: AbortSignal): Promise<DoctorItem> {
  const text = await new Promise<string>((resolve) => {
    execFile('git', ['--version'], { env, signal }, (_, stdout) => {
      resolve(stdout);
    });
  });
  const remedy = `Install Git ${MIN_GIT.join('.')} or later`;
  const found = /(\d+)\.(\d+)[\d.]*/.exec(text);
  if (!found) return failed('Git', 'it does not start', remedy);
  const [version, major, minor] = [found[0], Number(found[1]), Number(found[2])];
  return major > MIN_GIT[0] || (major === MIN_GIT[0] && minor >= MIN_GIT[1])
    ? ok('Git', version)
    : failed('Git', `${version} is too old`, remedy);
}

function checkConfig(configDir: string): [EffectiveConfig | null, DoctorItem[]] {
  try {
    const { config } = loadConfig({ configDir });
    loadPrompts({ configDir, agents: config.agents });
    return [config, [ok('Configuration', `profile ${config.profile}`)]];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return [
      null,
      error.message
        .split('\n')
        .map((line) => failed('Configuration', line, `Correct the file. They are in ${configDir}`)),
    ];
  }
}

function checkDataDir(path: string): DoctorItem {
  const name = 'Data directory';
  const canWrite = (dir: string): boolean => {
    try {
      accessSync(dir, constants.W_OK | constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (!existsSync(path)) {
    let parent = dirname(path);
    while (!existsSync(parent)) parent = dirname(parent);
    return canWrite(parent)
      ? ok(name, `${path} will be created when it is needed`)
      : failed(name, `${path} cannot be created`, `Allow yourself to write to ${parent}`);
  }
  const stat = statSync(path);
  if (!stat.isDirectory()) return failed(name, `${path} is not a directory`, 'Move that file away');
  if (stat.uid !== process.getuid?.() || !canWrite(path)) {
    return failed(name, `${path} is not yours to write to`, 'Make yourself its owner');
  }
  return (stat.mode & 0o077) === 0
    ? ok(name, path)
    : failed(name, `other users can open ${path}`, `Run: chmod 700 '${path}'`);
}

async function checkSandbox(sandbox: SandboxRunner): Promise<DoctorItem[]> {
  const name = 'Sandbox';
  const { problems } = sandbox.check();
  if (problems.length > 0) {
    return problems.map(({ detail, remedy }) => failed(name, detail, remedy));
  }
  const probe = await probeSandbox(sandbox);
  return probe.ok
    ? [ok(name, `${sandbox.name}: an attempt to get out of it failed, as it should`)]
    : probe.problems.map((problem) =>
        failed(
          name,
          problem,
          sandbox.name === 'seatbelt'
            ? 'Update macOS'
            : 'Allow user namespaces. For Ubuntu, see "Containment by platform" in docs/SECURITY.md',
        ),
      );
}

function remedyFor(provider: 'codex' | 'claude', reason: ReasonCode, configDir: string): string {
  const file = `${configDir}/config.yaml`;
  if (reason === 'NOT_AUTHENTICATED') return `Run: ${LOGIN[provider]}`;
  if (reason === 'AUTH_AMBIGUOUS' || reason === 'AUTH_MODE_MISMATCH') {
    return `Log in again with "${LOGIN[provider]}", or change providers.${provider}.billingMode in ${file} if you want to pay another way`;
  }
  if (reason === 'MODEL_UNAVAILABLE' || reason === 'EFFORT_UNSUPPORTED') {
    return `Choose another one under "agents" in ${file}. ReviewLoop never does that by itself`;
  }
  return 'Install ReviewLoop again, with its optional packages';
}

async function checkProvider(
  adapter: ProviderAdapter,
  provider: 'codex' | 'claude',
  config: EffectiveConfig,
  configDir: string,
  signal: AbortSignal,
): Promise<DoctorItem[]> {
  const name = NAMES[provider];
  const { billingMode } = config.providers[provider];
  const agents = Object.values(config.agents).filter((agent) => agent.provider === provider);
  if (agents.length === 0) return [ok(name, 'not used by this profile')];
  const limited = AbortSignal.any([signal, AbortSignal.timeout(config.timeouts.healthProbe)]);
  try {
    const health = await adapter.checkHealth(billingMode, limited);
    const problems = new Map<string, DoctorItem>();
    for (const { model, effort } of agents) {
      const problem = healthProblem(health, { billingMode, model, effort });
      if (problem) {
        const remedy = remedyFor(provider, problem.reason, configDir);
        problems.set(problem.detail, failed(name, problem.detail, remedy));
      }
    }
    if (problems.size > 0) return [...problems.values()];
    const models = [...new Set(agents.map((agent) => `${agent.model} (${agent.effort})`))];
    const version = health.version ?? 'unknown version';
    return [ok(name, `${version}, paid by ${billingMode}, ${models.join(', ')}`)];
  } catch (error) {
    if (signal.aborted) throw error;
    if (limited.aborted) {
      return [failed(name, 'it did not answer in time', 'Check your connection and try again')];
    }
    if (!(error instanceof ProviderError)) throw error;
    return [failed(name, error.message, remedyFor(provider, 'CAPABILITY_MISSING', configDir))];
  }
}

function checkEnvironment(env: Environment, config: EffectiveConfig | null): DoctorItem {
  const name = 'Environment';
  const used = [
    config?.providers.claude.billingMode === 'apiKey' && 'ANTHROPIC_API_KEY',
    config?.providers.codex.billingMode === 'apiKey' && 'CODEX_API_KEY',
  ];
  const removed = billingVariables(env).filter((variable) => !used.includes(variable));
  if (removed.length === 0) return ok(name, 'nothing in it changes who pays');
  return {
    name,
    status: 'warning',
    message: `agents will not see ${removed.join(', ')}`,
    remedy: 'Nothing to do. They could change who pays, so ReviewLoop removes them',
  };
}

/** Checks everything that a job needs. Calls no model. */
export async function runDoctor(deps: DoctorDeps, signal: AbortSignal): Promise<DoctorReport> {
  const { platform, home, env, providers, sandbox, redact } = deps;
  const items = [checkNode(deps.nodeVersion), await checkGit(env, signal)];
  if (platform !== 'darwin' && platform !== 'linux') {
    items.push(failed('Platform', `${platform} is not supported`, 'Use macOS, Linux or WSL 2'));
  } else {
    const { configDir, dataDir } = resolveAppPaths({ platform, home, env });
    const [config, found] = checkConfig(configDir);
    items.push(...found, checkDataDir(dataDir), ...(await checkSandbox(sandbox)));
    signal.throwIfAborted();
    if (config) {
      const results = await Promise.all(
        (['codex', 'claude'] as const).map((id) =>
          checkProvider(providers[id], id, config, configDir, signal),
        ),
      );
      items.push(...results.flat());
    } else {
      items.push({
        name: 'Providers',
        status: 'warning',
        message: 'not checked, because the configuration is not valid',
        remedy: 'Correct it and try again',
      });
    }
    items.push(checkEnvironment(env, config));
  }
  return {
    ok: items.every(({ status }) => status !== 'failed'),
    items: items.map((item) => ({
      ...item,
      message: redact(item.message),
      remedy: item.remedy === null ? null : redact(item.remedy),
    })),
  };
}
