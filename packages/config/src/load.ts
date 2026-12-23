import { join } from 'node:path';
import { idSchema } from '@reviewloop/contracts';
import { canonicalJson, sha256 } from './canonical.js';
import { ConfigError } from './error.js';
import { BUILTIN_DIR, readConfigFile, readRequiredConfigFile } from './files.js';
import { merge } from './merge.js';
import { parseFile, parseValue } from './parse.js';
import { loadProfile } from './profiles.js';
import {
  DefaultsFile,
  type EffectiveConfig,
  JobOverrides,
  RepositoryFile,
  UserFile,
} from './schema.js';
import { type CommandProposal, type ConfigNotice, tighten } from './trust.js';

export const REPOSITORY_FILE = '.reviewloop.yaml';

export interface LoadConfigInput {
  /** The user's config directory, see `resolveAppPaths`. */
  readonly configDir: string;
  readonly builtinDir?: string | undefined;
  /** Selects the user's own settings for one repository. */
  readonly repositoryId?: string | undefined;
  /** Text of `.reviewloop.yaml` at the pinned **base** commit. Untrusted. */
  readonly repositoryFile?: string | undefined;
  /** Profile chosen by a flag. */
  readonly profile?: string | undefined;
  /** Other flags, checked here. */
  readonly overrides?: unknown;
}

export interface ResolvedConfig {
  readonly config: EffectiveConfig;
  /** Commands the repository asks for. Not part of `config`, so nothing can run them by accident. */
  readonly proposals: readonly CommandProposal[];
  readonly notices: readonly ConfigNotice[];
  /** What `hash` covers. Store this text, so that the hash can be checked later. */
  readonly canonicalJson: string;
  readonly hash: string;
}

type Settings = Readonly<Record<string, unknown>>;

/** Removes the keys that describe a file and are not settings. */
function settingsOf(layer: Settings | undefined): Settings {
  const { version, profile, description, ...settings } = layer ?? {};
  return settings;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** Rules that need more than one setting. */
function checkWhole(
  { setup, checks, findings }: EffectiveConfig,
  proposals: readonly CommandProposal[],
): void {
  const issue = (path: string, message: string) => ({
    source: 'effective configuration',
    path,
    line: null,
    message,
  });
  const issues = Object.entries({
    setup: [...setup, ...proposals.filter((p) => p.kind === 'setup')],
    checks: [...checks, ...proposals.filter((p) => p.kind === 'check')],
  }).flatMap(([path, commands]) => {
    const names = commands.map((c) => c.name);
    return names.some((name, i) => names.indexOf(name) !== i)
      ? [issue(path, 'two commands have the same name')]
      : [];
  });
  if (findings.possibleDuplicateThreshold >= findings.sameThreshold) {
    issues.push(issue('findings', 'possibleDuplicateThreshold must be below sameThreshold'));
  }
  if (issues.length > 0) throw new ConfigError('INVALID_CONFIG', issues);
}

/** Resolves the configuration for one job. Later layers win. */
export function loadConfig(input: LoadConfigInput): ResolvedConfig {
  const { configDir, builtinDir = BUILTIN_DIR, repositoryId } = input;

  if (repositoryId !== undefined && !idSchema('repository').safeParse(repositoryId).success) {
    throw new ConfigError('INVALID_NAME', [
      { source: 'repository', path: '', line: null, message: 'must be a repository ID' },
    ]);
  }
  const defaults = readRequiredConfigFile(DefaultsFile, join(builtinDir, 'defaults.yaml'));
  const user = readConfigFile(UserFile, join(configDir, 'config.yaml'));
  const forRepository =
    repositoryId === undefined
      ? undefined
      : readConfigFile(UserFile, join(configDir, 'repos', `${repositoryId}.yaml`));
  const flags = parseValue(JobOverrides, input.overrides ?? {}, 'flags');

  const profileName = input.profile ?? forRepository?.profile ?? user?.profile ?? defaults.profile;
  const profile = loadProfile(profileName, { configDir, builtinDir });

  // Complete, because defaults hold every setting except agents and a profile holds every agent.
  const trusted = [profile, user, forRepository]
    .map(settingsOf)
    .reduce(merge, { ...settingsOf(defaults), profile: profileName }) as unknown as EffectiveConfig;

  const file = input.repositoryFile;
  const { config, proposals, notices } =
    file === undefined
      ? { config: trusted, proposals: [], notices: [] }
      : tighten(trusted, parseFile(RepositoryFile, file, REPOSITORY_FILE));

  // Flags come from the user, so they may go beyond what the repository asked for.
  const final = merge({ ...config }, settingsOf(flags)) as unknown as EffectiveConfig;
  checkWhole(final, proposals);

  const json = canonicalJson({ config: final, proposals });
  return deepFreeze({
    config: final,
    proposals,
    notices,
    canonicalJson: json,
    hash: sha256(json),
  });
}
