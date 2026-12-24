import { compareSeverity, type Severity } from '@reviewloop/contracts';
import picomatch from 'picomatch';

export interface RiskPolicy {
  readonly policy: 'off' | 'risk-based' | 'always';
  readonly triggers: {
    readonly iterations: number;
    readonly changedLines: number;
    readonly changedFiles: number;
    readonly severity: Severity;
  };
  readonly riskPaths: readonly string[];
}
export interface RiskFacts {
  readonly iteration: number;
  /** Paths and size of the whole branch, compared with the merge base. */
  readonly changedPaths: readonly string[];
  readonly changedLines: number;
  /** Of every finding of the job, closed ones included. */
  readonly severities: readonly Severity[];
}

/** Hidden files count too: `.github/workflows` is a typical risk path. */
export const matchesGlob = (path: string, globs: readonly string[]): boolean =>
  globs.length > 0 && picomatch.isMatch(path, [...globs], { dot: true });

/** Why the result needs an independent final review. Empty when it needs none. */
export function finalReviewReasons(
  { policy, triggers, riskPaths }: RiskPolicy,
  facts: RiskFacts,
): string[] {
  if (policy === 'off') return [];
  if (policy === 'always') return ['the profile always asks for one'];
  const risky = facts.changedPaths.filter((path) => matchesGlob(path, riskPaths));
  return [
    ...(facts.iteration >= triggers.iterations ? [`${facts.iteration} iterations`] : []),
    ...(facts.changedLines > triggers.changedLines ? [`${facts.changedLines} changed lines`] : []),
    ...(facts.changedPaths.length > triggers.changedFiles
      ? [`${facts.changedPaths.length} changed files`]
      : []),
    ...(facts.severities.some((s) => compareSeverity(s, triggers.severity) >= 0)
      ? [`a finding of severity ${triggers.severity} or above`]
      : []),
    ...(risky.length > 0 ? [`risk path ${risky[0] ?? ''}`] : []),
  ];
}
