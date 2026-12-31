import type { ReasonCode, Stage } from '@reviewloop/contracts';
import type {
  CheckRunner,
  Clock,
  IdSource,
  JobConfig,
  JobRecord,
  Lease,
  PromptRenderer,
  ProviderAdapter,
  Redactor,
  Store,
  Workspace,
} from '../ports/index.js';

export interface EngineDeps {
  readonly store: Store;
  readonly workspace: Workspace;
  readonly checks: CheckRunner;
  /** By the provider name used in the configuration. */
  readonly providers: Readonly<Record<string, ProviderAdapter>>;
  readonly prompts: PromptRenderer;
  readonly redactor: Redactor;
  readonly clock: Clock;
  readonly ids: IdSource;
  /** Different for every start of the engine, so that a lease of an earlier one is recognized. */
  readonly engineId: string;
  readonly maxConcurrentJobs: number;
}

/** What a stage needs while the engine works on its job. */
export interface RunContext extends EngineDeps {
  readonly jobId: JobRecord['id'];
  readonly config: JobConfig['config'];
  readonly promptHashes: JobConfig['prompts'];
  readonly leases: () => readonly Lease[];
  /** Aborted when the job must stop: pause, cancel, shutdown or a lost lease. */
  readonly signal: AbortSignal;
}

/** Does the work of one state and commits the transition that ends it. */
export type StageHandler = (context: RunContext, job: JobRecord) => Promise<void>;
export type StageHandlers = Readonly<Partial<Record<Stage, StageHandler>>>;

export type EngineErrorCode =
  | 'NOT_FOUND'
  | 'ILLEGAL_TRANSITION'
  | 'DISCLOSURE_REQUIRED'
  | 'INVALID_CONFIG'
  | 'REMEDY_REQUIRED'
  | 'REMEDY_UNSUPPORTED'
  | 'ALREADY_ANSWERED'
  | 'INVALID_ANSWER'
  | 'ALREADY_DECIDED'
  | 'SUBJECT_CHANGED'
  | 'REASON_REQUIRED'
  | 'INVALID_TARGET'
  | 'NO_CHECKPOINT';

/** A request of the user that cannot be carried out. Nothing was changed. */
export class EngineError extends Error {
  override readonly name = 'EngineError';

  constructor(
    readonly code: EngineErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** The job was paused, cancelled or taken over meanwhile. The result of the stage is dropped. */
export class Superseded extends Error {
  override readonly name = 'Superseded';
}

/** The stage cannot go on, and the user has to do something about it. */
export class StageStop extends Error {
  override readonly name = 'StageStop';

  constructor(
    readonly reason: ReasonCode,
    readonly detail: string,
  ) {
    super(`${reason}: ${detail}`);
  }
}
