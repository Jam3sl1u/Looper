import type { Environment } from './daemon-process.js';

export interface CommandContext {
  readonly env: Environment;
  readonly home: string;
  /** Where relative paths start. */
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Asks a person. Missing if there is none, as in a script. */
  readonly ask?: (question: string) => Promise<string>;
  /** Starts the daemon. Returns before it is ready. */
  readonly launch: () => Promise<void>;
  /** Runs a program of the system, such as `systemctl`. Fails if the program does. */
  readonly system: (command: string, args: readonly string[]) => Promise<void>;
}
