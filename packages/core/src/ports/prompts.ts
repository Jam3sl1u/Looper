import type { AgentRole } from '@reviewloop/contracts';

/** The only values a prompt file may refer to. None of them comes from the repository's text. */
export interface PromptVariables {
  readonly iteration: number;
  readonly maxIterations: number;
  readonly sourceCommit: string;
  readonly baseCommit: string;
  readonly mergeBase: string;
  readonly minimumSeverity: string;
}

export interface UntrustedSection {
  readonly title: string;
  readonly content: string;
}

export interface PromptRequest {
  readonly role: AgentRole;
  /** The prompt file, as frozen with the job. */
  readonly prompt: string;
  /** The rules that hold for every prompt, as frozen with the job. */
  readonly constraints: string;
  readonly variables: PromptVariables;
  /** Facts stated by the engine. */
  readonly context: string;
  /** Text from the repository or from another agent. */
  readonly untrusted: readonly UntrustedSection[];
}

export interface PromptRenderer {
  render(request: PromptRequest): { readonly system: string; readonly task: string };
}
