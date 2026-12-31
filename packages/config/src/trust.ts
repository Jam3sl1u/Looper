import { compareSeverity, type Severity } from '@reviewloop/contracts';
import { type EffectiveConfig, FINAL_REVIEW_POLICIES, type RepositoryFile } from './schema.js';

/** A command the repository asks for. It must not run until the user approves its exact text. */
export interface CommandProposal {
  readonly kind: 'setup' | 'check';
  readonly name: string;
  readonly argv: readonly string[];
  readonly timeout: number | null;
  readonly required: boolean;
}

/**
 * Adds the proposed commands that the user approved to the settings. They get no network and no
 * variables, because a repository cannot even ask for those.
 */
export function adoptCommands<T extends Pick<Tightened, 'config' | 'proposals'>>(
  resolved: T,
  isApproved: (proposal: CommandProposal) => boolean,
): T {
  const approved = resolved.proposals.filter(isApproved);
  const command = ({ name, argv, timeout, required }: CommandProposal) => ({
    name,
    argv: [...argv],
    shell: false,
    network: false,
    env: [],
    timeout,
    required,
  });
  const { setup, checks } = resolved.config;
  return {
    ...resolved,
    config: {
      ...resolved.config,
      setup: [
        ...setup,
        ...approved
          .filter((p) => p.kind === 'setup')
          .map(command)
          .map(({ required, ...rest }) => rest),
      ],
      checks: [...checks, ...approved.filter((p) => p.kind === 'check').map(command)],
    },
    proposals: resolved.proposals.filter((p) => !approved.includes(p)),
  };
}

/** Something the repository file asked for that was not applied. */
export interface ConfigNotice {
  readonly code: 'LOOSER_IGNORED' | 'DIFFERENT_COMMAND_IGNORED' | 'UNKNOWN_COMMAND_IGNORED';
  readonly path: string;
}

export interface Tightened {
  readonly config: EffectiveConfig;
  readonly proposals: readonly CommandProposal[];
  readonly notices: readonly ConfigNotice[];
}

const sameArgv = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((arg, i) => arg === b[i]);

/** Applies an untrusted repository file. No result is less strict than the trusted config. */
export function tighten(trusted: EffectiveConfig, file: RepositoryFile): Tightened {
  const notices: ConfigNotice[] = [];
  const proposals: CommandProposal[] = [];
  const ignore = (code: ConfigNotice['code'], path: string): void => {
    notices.push({ code, path });
  };

  /** Takes the requested value where it is stricter. `strictness` is negative if `a` is stricter. */
  function stricter<T>(
    path: string,
    current: T,
    asked: T | undefined,
    strictness: (a: T, b: T) => number,
  ): T {
    if (asked === undefined) return current;
    const order = strictness(asked, current);
    if (order > 0) ignore('LOOSER_IGNORED', path);
    return order < 0 ? asked : current;
  }
  const lower = (path: string, current: number, asked: number | undefined): number =>
    stricter(path, current, asked, (a, b) => a - b);
  // A lower threshold covers more findings, so it is the stricter one.
  const severity = (path: string, current: Severity, asked: Severity | undefined): Severity =>
    stricter(path, current, asked, compareSeverity);

  /** Lowers every number that the file mentions. */
  function lowerAll<T extends Record<string, number>>(
    section: string,
    current: T,
    asked: Partial<Record<keyof T, number | undefined>> | undefined,
  ): T {
    const entries = Object.entries(current).map(([key, value]) => [
      key,
      lower(`${section}.${key}`, value, asked?.[key]),
    ]);
    return Object.fromEntries(entries) as T;
  }

  const { workflow, riskTriggers, agents } = trusted;
  const { finalVerification } = agents;

  const checks = trusted.checks.map((check) => {
    const asked = file.checks?.find((c) => c.name === check.name);
    if (!asked) return check;
    const path = `checks.${check.name}`;
    if (
      (asked.argv && !sameArgv(asked.argv, check.argv)) ||
      (asked.timeout !== undefined && asked.timeout !== check.timeout)
    ) {
      ignore('DIFFERENT_COMMAND_IGNORED', path);
    }
    if (check.required && asked.required === false) ignore('LOOSER_IGNORED', `${path}.required`);
    return { ...check, required: check.required || asked.required === true };
  });

  const propose = (
    kind: CommandProposal['kind'],
    asked: { name: string; argv?: string[] | undefined; timeout?: number | undefined },
    required: boolean,
  ): void => {
    const path = `${kind === 'setup' ? 'setup' : 'checks'}.${asked.name}`;
    const { name, argv, timeout = null } = asked;
    if (argv) proposals.push({ kind, name, argv, timeout, required });
    else ignore('UNKNOWN_COMMAND_IGNORED', path);
  };
  for (const asked of file.setup ?? []) {
    const known = trusted.setup.find((c) => c.name === asked.name);
    if (!known) propose('setup', asked, true);
    else if (!asked.argv || !sameArgv(asked.argv, known.argv)) {
      ignore('DIFFERENT_COMMAND_IGNORED', `setup.${asked.name}`);
    }
  }
  for (const asked of file.checks ?? []) {
    if (!trusted.checks.some((c) => c.name === asked.name)) {
      propose('check', asked, asked.required ?? true);
    }
  }

  const config: EffectiveConfig = {
    ...trusted,
    agents: {
      ...agents,
      finalVerification: {
        ...finalVerification,
        policy: stricter(
          'agents.finalVerification.policy',
          finalVerification.policy,
          file.agents?.finalVerification.policy,
          (a, b) => FINAL_REVIEW_POLICIES.indexOf(b) - FINAL_REVIEW_POLICIES.indexOf(a),
        ),
      },
    },
    workflow: {
      ...workflow,
      maxIterations: lower(
        'workflow.maxIterations',
        workflow.maxIterations,
        file.workflow?.maxIterations,
      ),
      maxRepeatedFindingAttempts: lower(
        'workflow.maxRepeatedFindingAttempts',
        workflow.maxRepeatedFindingAttempts,
        file.workflow?.maxRepeatedFindingAttempts,
      ),
      minimumActionableSeverity: severity(
        'workflow.minimumActionableSeverity',
        workflow.minimumActionableSeverity,
        file.workflow?.minimumActionableSeverity,
      ),
    },
    limits: lowerAll('limits', trusted.limits, file.limits),
    timeouts: lowerAll('timeouts', trusted.timeouts, file.timeouts),
    riskTriggers: {
      iterations: lower(
        'riskTriggers.iterations',
        riskTriggers.iterations,
        file.riskTriggers?.iterations,
      ),
      changedLines: lower(
        'riskTriggers.changedLines',
        riskTriggers.changedLines,
        file.riskTriggers?.changedLines,
      ),
      changedFiles: lower(
        'riskTriggers.changedFiles',
        riskTriggers.changedFiles,
        file.riskTriggers?.changedFiles,
      ),
      severity: severity(
        'riskTriggers.severity',
        riskTriggers.severity,
        file.riskTriggers?.severity,
      ),
    },
    riskPaths: [...new Set([...trusted.riskPaths, ...(file.riskPaths ?? [])])],
    checks,
  };
  return { config, proposals, notices };
}
