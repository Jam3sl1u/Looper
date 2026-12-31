import type {
  AgentEventSink,
  AgentRole,
  BillingMode,
  Effort,
  ProviderCapabilities,
  ProviderErrorKind,
  ProviderHealth,
  ProviderId,
} from '@reviewloop/contracts';

export interface SpawnedProcess {
  readonly pid: number;
  /** As the operating system reports it. Together with `pid` it identifies the process. */
  readonly startedAt: string;
}

export interface AgentRunRequest {
  readonly attemptId: string;
  readonly role: AgentRole;
  readonly model: string;
  readonly effort: Effort;
  readonly access: 'read-only' | 'workspace-write';
  /** Absolute path of the worktree. */
  readonly workspace: string;
  /** `system` is trusted. `task` holds text from the repository, marked as untrusted. */
  readonly prompt: { readonly system: string; readonly task: string };
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly billingMode: BillingMode;
  /** The user allowed charges beyond the plan, for this job. Otherwise the run must stop. */
  readonly allowPaidOverage: boolean;
  /** Continue this session, whose last answer had these errors. */
  readonly repair?: { readonly sessionId: string; readonly errors: readonly string[] };
  /** Call before the agent can do anything. `null` means that there is no process to track. */
  readonly onSpawn: (process: SpawnedProcess | null) => void;
}

export interface AgentRunResult {
  /** The report as the provider returned it. Only the engine decides whether it is valid. */
  readonly output: unknown;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  capabilities(): ProviderCapabilities;
  /**
   * Says how a run would be billed with the configured mode. Makes no model call, and never
   * reports credentials.
   */
  checkHealth(configured: BillingMode, signal: AbortSignal): Promise<ProviderHealth>;
  /**
   * Runs one agent to its end. Session, served model and usage arrive as events, so that a run
   * that fails reports them too. Every failure is a `ProviderError`. When it returns or throws, also
   * after an abort, nothing of the run may still be able to change files.
   */
  run(request: AgentRunRequest, sink: AgentEventSink, signal: AbortSignal): Promise<AgentRunResult>;
}

/** What to tell an agent whose answer had errors. */
export const correctionRequest = (errors: readonly string[]): string =>
  [
    'Your last answer was rejected. Correct these problems and answer again, completely:',
    ...errors.map((error) => `- ${error}`),
  ].join('\n');

export class ProviderError extends Error {
  override readonly name = 'ProviderError';
  /** When a limit ends, if the provider said so. */
  readonly resetsAt: number | null;

  /** `message` is shown to the user and must be free of secrets. */
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    { resetsAt = null, ...options }: ErrorOptions & { resetsAt?: number | null } = {},
  ) {
    super(message, options);
    this.resetsAt = resetsAt;
  }
}
