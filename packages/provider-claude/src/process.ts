import type { SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { type Launch, prepareLaunch, type ProcessIdentity } from '@reviewloop/security';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const MAX_STDERR = 4000;

export interface ContainedCommand {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly release: () => void;
}

/**
 * A process that the SDK can use at once, although preparing the sandbox takes a moment. It runs
 * under the launcher, so it only starts when the engine agrees, and ends with everything it
 * started.
 */
export class ContainedProcess extends EventEmitter implements SpawnedProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  /** Why it could not start. */
  error: Error | null = null;
  stderr = '';
  readonly #started: Promise<void>;
  #launch: Launch | undefined;
  #command: ContainedCommand | undefined;
  #closing: Promise<void> | undefined;

  constructor(
    private readonly options: {
      readonly contain: () => Promise<ContainedCommand>;
      readonly cwd: string;
      readonly onSpawn: (process: ProcessIdentity) => void;
      readonly killAfterMs?: number;
    },
  ) {
    super();
    // Nobody may be left to listen when a stopped process reports its end.
    this.on('error', () => undefined);
    this.stdin.on('error', () => undefined);
    this.#started = this.#start().catch((error: unknown) => {
      this.#fail(error instanceof Error ? error : new Error(String(error)));
    });
  }

  async #start(): Promise<void> {
    const { contain, cwd, onSpawn, killAfterMs } = this.options;
    this.#command = await contain();
    const launch = await prepareLaunch({
      command: this.#command.argv,
      onSpawn,
      ...(killAfterMs !== undefined && { killAfterMs }),
    });
    this.#launch = launch;
    if (this.killed) {
      this.#end(143);
      return;
    }
    const child = spawn(launch.path, [], {
      cwd,
      env: { ...this.#command.env, ...launch.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => undefined);
    this.stdin.pipe(child.stdin);
    child.stdout.pipe(this.stdout);
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-MAX_STDERR);
    });
    child.once('error', (error) => {
      this.#fail(error);
    });
    child.once('close', (code) => {
      this.error ??= launch.error() ?? null;
      this.#end(code ?? 1);
    });
  }

  #fail(error: Error): void {
    this.error ??= error;
    this.emit('error', error);
    this.#end(1);
  }

  #end(code: number): void {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.stdout.end();
    this.emit('exit', code, null);
  }

  kill(): boolean {
    void this.close();
    return true;
  }

  /** Stops the process and everything it started, and waits for that. */
  close(): Promise<void> {
    this.killed = true;
    this.#closing ??= this.#started.then(async () => {
      await this.#launch?.close();
      this.#command?.release();
    });
    return this.#closing;
  }
}
