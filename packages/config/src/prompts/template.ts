import { ConfigError } from '../error.js';

/** Values set by the engine. Text from the reviewed repository must never be added here. */
export interface PromptVariables {
  readonly iteration: number;
  readonly maxIterations: number;
  readonly sourceCommit: string;
  readonly baseCommit: string;
  readonly mergeBase: string;
  readonly minimumSeverity: string;
}

export const PROMPT_VARIABLES = [
  'iteration',
  'maxIterations',
  'sourceCommit',
  'baseCommit',
  'mergeBase',
  'minimumSeverity',
] as const satisfies readonly (keyof PromptVariables)[];

// `\{{` stands for literal braces.
const PLACEHOLDER = /(\\)?\{\{([^{}\n]*)\}\}/g;

const isVariable = (name: string): name is keyof PromptVariables =>
  (PROMPT_VARIABLES as readonly string[]).includes(name);

/** Fails for a variable that does not exist, so that a job finds out before it starts. */
export function checkTemplate(text: string, source: string): void {
  const issues = [...text.matchAll(PLACEHOLDER)]
    .filter(([, escaped, name = '']) => escaped === undefined && !isVariable(name.trim()))
    .map((match) => ({
      source,
      path: '',
      line: text.slice(0, match.index).split('\n').length,
      message: `unknown variable; available: ${PROMPT_VARIABLES.join(', ')}; write \\{{ for literal braces`,
    }));
  if (issues.length > 0) throw new ConfigError('INVALID_PROMPT', issues);
}

/** One pass, so that a value is never expanded itself. Everything else stays byte for byte. */
export const expand = (text: string, variables: PromptVariables): string =>
  text.replace(PLACEHOLDER, (whole, escaped: string | undefined, name: string) => {
    if (escaped !== undefined) return whole.slice(1);
    const key = name.trim();
    if (!isVariable(key)) throw new Error('the prompt was not checked');
    return String(variables[key]);
  });
