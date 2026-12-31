import type { RuntimeOptions } from '@reviewloop/runtime';

export interface CommandContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  /** Where relative paths start. */
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Asks a person. Missing if there is none, as in a script. */
  readonly ask?: (question: string) => Promise<string>;
  /** Stand-ins for the real providers. Only tests set it. */
  readonly providers?: RuntimeOptions['providers'];
  readonly notify?: RuntimeOptions['notify'];
  readonly wrap?: RuntimeOptions['wrap'];
}
