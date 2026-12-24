import type { CheckOutcome, ValidationRunKind } from '@reviewloop/contracts';

export interface CheckCommand {
  readonly name: string;
  readonly argv: readonly string[];
  readonly network: boolean;
  /** Names of variables to pass on. */
  readonly env: readonly string[];
  readonly timeoutMs: number;
}

export interface CheckRunRequest {
  readonly kind: ValidationRunKind;
  readonly workspace: string;
  readonly command: CheckCommand;
}

export interface CheckOutput {
  /** ERROR means that the command could not run at all, which is no statement about the code. */
  readonly outcome: CheckOutcome;
  readonly exitCode: number | null;
  readonly durationMs: number;
  /** Names the failure as precisely as the output allows. Null when it says nothing. */
  readonly failureSignature: string | null;
  readonly log: {
    readonly content: string;
    readonly truncated: boolean;
    readonly redacted: boolean;
  } | null;
}

/** The sandbox cannot start. Commands never run without it. */
export class SandboxUnavailableError extends Error {
  override readonly name = 'SandboxUnavailableError';
}

export interface CheckRunner {
  /** Name of the sandbox, recorded with every run. */
  readonly sandbox: string;
  /**
   * Runs one command to its end, at most for `timeoutMs`. It throws only when the sandbox is not
   * available or the signal is aborted. No process may be left when it returns or throws.
   */
  run(request: CheckRunRequest, signal: AbortSignal): Promise<CheckOutput>;
}
