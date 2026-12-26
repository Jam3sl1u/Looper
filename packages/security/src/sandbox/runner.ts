export interface SandboxStatus {
  readonly ok: boolean;
  /** What is missing, and how to get it. */
  readonly problems: readonly { readonly detail: string; readonly remedy: string }[];
}

/** All paths are absolute. A more specific rule wins over a general one. */
export interface SandboxCommand {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly read: { readonly deny: readonly string[]; readonly allow: readonly string[] };
  readonly write: { readonly allow: readonly string[]; readonly deny: readonly string[] };
  /** Hosts that may be reached. None means no network. */
  readonly hosts: readonly string[];
}

export interface WrappedCommand {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** Call when the command ended, or was never started. */
  release(): void;
}

/** The sandbox cannot start. The command must not run without it. */
export class SandboxError extends Error {
  override readonly name = 'SandboxError';
}

export interface SandboxRunner {
  readonly name: string;
  check(): SandboxStatus;
  /** Turns a command into one that runs contained. Throws a `SandboxError` if that is impossible. */
  wrap(command: SandboxCommand): Promise<WrappedCommand>;
  close(): Promise<void>;
}
