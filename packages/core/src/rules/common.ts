import type { AgentQuestion } from '@reviewloop/contracts';
import type { TrackedFinding } from '../findings/index.js';

/** Messages for the agent. Each says what to correct, because the agent gets to try again. */
export type Problems = readonly string[];

/** Topics starting with this belong to questions that the engine asks itself. */
export const ENGINE_TOPIC_PREFIX = 'engine-';

/** Relative, inside the repository, and not Git's own data. */
export function isRepositoryPath(path: string): boolean {
  const parts = path.split('/');
  return (
    path !== '' &&
    !/[\0\\]/.test(path) &&
    !/^[A-Za-z]:/.test(path) &&
    parts.every((part) => part !== '' && part !== '.' && part !== '..') &&
    parts[0]?.toLowerCase() !== '.git'
  );
}

export const pathProblems = (paths: readonly string[], where: string): string[] =>
  paths
    .filter((path) => !isRepositoryPath(path))
    .map((path) => `${where}: ${JSON.stringify(path)} is not a path relative to the repository`);

export const duplicatesIn = (values: readonly string[]): string[] => [
  ...new Set(values.filter((value, i) => values.indexOf(value) !== i)),
];

export const hasBlockingQuestion = (questions: readonly AgentQuestion[]): boolean =>
  questions.some((q) => q.blocking);

export function questionProblems(
  questions: readonly AgentQuestion[],
  context: {
    readonly findings: readonly TrackedFinding[];
    readonly answeredTopics: ReadonlySet<string>;
  },
): string[] {
  const refs = new Set(context.findings.map((f) => f.ref));
  return [
    ...duplicatesIn(questions.map((q) => q.topicKey)).map(
      (topic) => `questions: topic "${topic}" is used twice`,
    ),
    ...questions.flatMap((q) => {
      const where = `question "${q.topicKey}"`;
      const choices = q.choices.map((c) => c.id);
      return [
        ...(q.topicKey.startsWith(ENGINE_TOPIC_PREFIX)
          ? [`${where}: topics starting with "${ENGINE_TOPIC_PREFIX}" are reserved`]
          : []),
        ...(q.blocking && context.answeredTopics.has(q.topicKey)
          ? [`${where}: the user already answered this; use the answer in the task context`]
          : []),
        ...(q.findingId !== null && !refs.has(q.findingId)
          ? [`${where}: there is no finding ${JSON.stringify(q.findingId)}`]
          : []),
        ...(duplicatesIn(choices).length > 0 ? [`${where}: two choices have the same id`] : []),
        ...(q.recommendedChoiceId !== null && !choices.includes(q.recommendedChoiceId)
          ? [`${where}: recommendedChoiceId is not one of the choices`]
          : []),
        ...pathProblems(q.paths, where),
      ];
    }),
  ];
}
