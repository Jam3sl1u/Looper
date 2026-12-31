import {
  type CheckOutput,
  type CheckRunner,
  type CheckRunRequest,
  SandboxUnavailableError,
  testSignature,
} from '@reviewloop/core/ports';
import {
  childEnv,
  type Environment,
  type Launch,
  prepareLaunch,
  probeSandbox,
  type Redactor,
  SandboxError,
  type SandboxRunner,
  type WrappedCommand,
} from '@reviewloop/security';
import { spawn } from 'node:child_process';
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';
import { hostsFor } from './hosts.js';
import { HeadAndTail, WholeOrNothing } from './output.js';
import { findFailingTests } from './parsers.js';

/** Of each end of the log. Both together stay below what redaction takes at once. */
const LOG_BYTES = 1_500_000;
/** Of standard output, to look for failing tests. */
const REPORT_BYTES = 8 * 1024 * 1024;
/** How the shell and `env` say that a program cannot be started, or is not there. */
const NOT_RUNNABLE = [126, 127];
/** To read what is left after the command ended. */
const DRAIN_MS = 1000;
const PRIVATE = { recursive: true, mode: 0o700 } as const;

/** Where programs keep logins, below the user's home directory. */
const CREDENTIALS = [
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.kube',
  '.docker',
  '.config/gcloud',
  '.config/gh',
  '.config/git/credentials',
  '.codex',
  '.claude',
  '.claude.json',
  '.netrc',
  '.npmrc',
  '.yarnrc.yml',
  '.pypirc',
  '.pgpass',
  '.git-credentials',
  '.cargo/credentials',
  '.cargo/credentials.toml',
  '.m2/settings.xml',
  '.gradle/gradle.properties',
  '.local/share/keyrings',
  'Library/Keychains',
  'Library/Application Support/Claude',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox',
];

export interface CheckRunnerOptions {
  readonly env: Environment;
  /** The user's home directory. */
  readonly home: string;
  readonly sandbox: SandboxRunner;
  readonly redactor: Redactor;
  /** Private directory for the homes and temporary files of commands. */
  readonly stateDir: string;
  /** Directories of ReviewLoop that no command may read. */
  readonly ownDirs: readonly string[];
  readonly killAfterMs?: number;
}

const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

/** Whether the program of a command exists. The sandbox would only report an exit code. */
function isInstalled(program: string, workspace: string, path: string): boolean {
  const places = program.includes('/')
    ? [resolve(workspace, program)]
    : path
        .split(delimiter)
        .map((dir) => join(isAbsolute(dir) ? dir : join(workspace, dir), program));
  return places.some((file) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

/** Runs setup and check commands in the sandbox. */
export function createCheckRunner(options: CheckRunnerOptions): CheckRunner {
  const { env, home, sandbox, redactor, stateDir, killAfterMs } = options;
  let tested: Promise<void> | undefined;

  async function testSandbox(): Promise<void> {
    const { ok, problems } = await probeSandbox(sandbox);
    if (!ok) throw new SandboxUnavailableError(`the sandbox does not hold: ${problems.join('; ')}`);
  }

  async function run(
    { workspace, command }: CheckRunRequest,
    signal: AbortSignal,
  ): Promise<CheckOutput> {
    signal.throwIfAborted();
    // Installed is not enough. Once for each start of the engine, and again after a failure.
    tested ??= testSandbox().catch((error: unknown) => {
      tested = undefined;
      throw error;
    });
    await tested;
    signal.throwIfAborted();

    const notRun = (reason: string): CheckOutput => ({
      outcome: 'ERROR',
      exitCode: null,
      durationMs: 0,
      failureSignature: null,
      log: { content: reason, truncated: false, redacted: true },
    });
    const [program = ''] = command.argv;
    if (!isInstalled(program, workspace, env['PATH'] ?? '')) {
      return notRun(redactor.redact(`The program "${program}" is not installed, or not in PATH.`));
    }

    // Kept for the whole job: package managers put there what later commands need.
    mkdirSync(join(stateDir, 'homes', basename(workspace)), PRIVATE);
    const ownHome = real(join(stateDir, 'homes', basename(workspace)));
    mkdirSync(join(stateDir, 'tmp'), PRIVATE);
    const tmp = real(mkdtempSync(join(stateDir, 'tmp', 'run-')));
    const denied = [
      ...CREDENTIALS.map((path) => join(home, path)),
      env['CODEX_HOME'],
      env['CLAUDE_CONFIG_DIR'],
      ...options.ownDirs,
      stateDir,
    ].filter((path) => path !== undefined && isAbsolute(path)) as string[];

    let wrapped: WrappedCommand | undefined;
    let launch: Launch | undefined;
    try {
      wrapped = await sandbox.wrap({
        argv: command.argv,
        env: childEnv(env, {
          allow: ['PATH', 'LANG', 'LC_*', ...command.env],
          set: { CI: '1', HOME: ownHome, TMPDIR: tmp },
        }),
        read: { deny: [...new Set(denied.map(real))], allow: [workspace, ownHome, tmp] },
        write: { allow: [workspace, ownHome, tmp], deny: [join(workspace, '.git')] },
        hosts: hostsFor(command.network),
      });
      launch = await prepareLaunch({
        command: wrapped.argv,
        // The engine recorded the attempt already, and knows its commands by their outcome.
        onSpawn: () => undefined,
        ...(killAfterMs !== undefined && { killAfterMs }),
      });
      return await collect(launch, wrapped.env, workspace, command.timeoutMs, signal, [
        `${workspace}/`,
        workspace,
        tmp,
        ownHome,
      ]);
    } catch (error) {
      if (error instanceof SandboxError) {
        throw new SandboxUnavailableError(error.message, { cause: error });
      }
      throw error;
    } finally {
      await launch?.close();
      wrapped?.release();
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  async function collect(
    launch: Launch,
    commandEnv: Readonly<Record<string, string>>,
    cwd: string,
    timeoutMs: number,
    signal: AbortSignal,
    paths: readonly string[],
  ): Promise<CheckOutput> {
    const log = new HeadAndTail(LOG_BYTES);
    const report = new WholeOrNothing(REPORT_BYTES);
    const startedAt = performance.now();
    const child = spawn(launch.path, [], {
      cwd,
      env: { ...commandEnv, ...launch.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk: Buffer) => {
      log.add(chunk);
      report.add(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      log.add(chunk);
    });
    const late = new AbortController();
    const stop = (): void => void launch.close();
    const timer = setTimeout(() => {
      late.abort();
      stop();
    }, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    let code: number;
    try {
      code = await new Promise<number>((done, fail) => {
        child.once('error', fail);
        // On macOS a process that left the group can keep the output open.
        child.once('exit', () => {
          setTimeout(() => {
            child.stdout.destroy();
            child.stderr.destroy();
          }, DRAIN_MS).unref();
        });
        child.once('close', (status) => {
          done(status ?? 1);
        });
      });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
    signal.throwIfAborted();
    const isLate = late.signal.aborted;

    const { head, tail } = log.read();
    const content = [
      redactor.redact(head),
      ...(tail === null ? [] : ['[output left out]\n', redactor.redact(tail)]),
      ...(isLate ? [`\n[stopped after ${timeoutMs / 1000} s]\n`] : []),
    ].join('');
    const outcome = isLate
      ? 'TIMED_OUT'
      : code === 0
        ? 'PASSED'
        : NOT_RUNNABLE.includes(code)
          ? 'ERROR'
          : 'FAILED';
    const output = outcome === 'FAILED' ? report.read() : null;
    const tests = output === null ? null : findFailingTests(output, paths);
    return {
      outcome,
      exitCode: isLate ? null : code,
      durationMs: Math.round(performance.now() - startedAt),
      failureSignature: tests && redactor.redact(testSignature(code, tests)),
      log: { content, truncated: tail !== null, redacted: true },
    };
  }

  return { sandbox: sandbox.name, run };
}
