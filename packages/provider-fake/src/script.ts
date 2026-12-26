import type { AgentEvent, AgentRole, ProviderErrorKind } from '@reviewloop/contracts';
import type { AgentRunRequest } from '@reviewloop/core/ports';

export interface FakeCall {
  readonly request: AgentRunRequest;
  /** Counts the calls for this role from 1, repairs included. */
  readonly nth: number;
}

export interface FakeStep {
  /** Reported before the answer, in this order. */
  readonly events?: readonly AgentEvent[];
  /** Changes files, as an implementer does. */
  readonly edit?: (workspace: string) => void | Promise<void>;
  readonly delayMs?: number;
  readonly answer:
    | { readonly output: unknown }
    | {
        readonly error: ProviderErrorKind;
        readonly message?: string;
        readonly resetsAt?: number;
      }
    /** Never answers; ends only by abort. */
    | 'hang';
}

/** Decides what the agent does. To survive a rerun, base it on the request and the files. */
export type FakeScript = (call: FakeCall) => FakeStep | Promise<FakeStep>;

export type RoleSteps = Partial<Record<AgentRole, readonly (FakeStep | FakeScript)[]>>;

/** Plays the steps of each role in order. One call more than planned is a mistake of the test. */
export function playInOrder(steps: RoleSteps): FakeScript {
  return (call) => {
    const { role } = call.request;
    const step = steps[role]?.[call.nth - 1];
    if (step === undefined) throw new Error(`the script has no step ${call.nth} for ${role}`);
    return typeof step === 'function' ? step(call) : step;
  };
}

export const answer = (output: unknown): FakeStep => ({ answer: { output } });
export const failure = (
  error: ProviderErrorKind,
  more: { message?: string; resetsAt?: number } = {},
): FakeStep => ({ answer: { error, ...more } });
