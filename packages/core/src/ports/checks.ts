import type { CheckOutcome, ValidationRunKind } from '@reviewloop/contracts';

export interface CheckCommand {
  readonly name: string;
  readonly argv: readonly string[];
  /** True means the public package registries. A list names other hosts instead. */
  readonly network: boolean | readonly string[];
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

/** The signature of a failure for which the output names the failing tests. */
export const testSignature = (exitCode: number, tests: readonly string[]): string =>
  `tests ${exitCode} ${JSON.stringify([...new Set(tests)].sort())}`;

/** Exit code and tests of such a signature. Null for every other one. */
export function failingTests(signature: string): { exitCode: number; tests: string[] } | null {
  const match = /^tests (\d+) (\[".*"\])$/s.exec(signature);
  if (!match?.[2]) return null;
  try {
    return { exitCode: Number(match[1]), tests: JSON.parse(match[2]) as string[] };
  } catch {
    return null;
  }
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
