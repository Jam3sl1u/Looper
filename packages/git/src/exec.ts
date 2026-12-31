import { WorkspaceError } from '@reviewloop/core/ports';
import { childEnv, type Environment } from '@reviewloop/security';
import { execFile } from 'node:child_process';

const MAX_OUTPUT = 512 * 1024 * 1024;

/** Where a command works. Naming all three keeps Git from looking for a repository itself. */
export type GitPlace =
  string | { readonly cwd: string; readonly gitDir: string; readonly workTree: string };

export interface GitOptions {
  readonly input?: string;
  /** Exit codes that are an answer and no failure. */
  readonly allow?: readonly number[];
  readonly env?: Readonly<Record<string, string>>;
}
export interface GitOutput {
  readonly code: number;
  readonly stdout: Buffer;
}

export class GitError extends Error {
  override readonly name = 'GitError';

  constructor(
    readonly code: number | string | null,
    readonly command: string,
    readonly stderr: string,
  ) {
    super(`git ${command} failed (${code ?? 'stopped'}): ${stderr.trim().slice(0, 500)}`);
  }
}

export interface Git {
  run(place: GitPlace, args: readonly string[], options?: GitOptions): Promise<GitOutput>;
  /** Output as text without the last line break. */
  text(place: GitPlace, args: readonly string[], options?: GitOptions): Promise<string>;
}

// Nothing that is configured or committed may start a program or change what is shown.
const SETTINGS = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.quotePath=false',
  'commit.gpgsign=false',
  'gc.auto=0',
  'maintenance.auto=false',
  // A worktree has every file, even if the user's checkout has not.
  'core.sparseCheckout=false',
  'i18n.commitEncoding=UTF-8',
];

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
/** Decodes names. A lossy name would later point to another file, or to none. */
export function decodeNames(bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new WorkspaceError('INVALID_REPOSITORY', 'a file name is not valid UTF-8');
  }
}
/** Splits output of commands with `-z`. */
export const splitZ = (bytes: Uint8Array): string[] => decodeNames(bytes).split('\0').slice(0, -1);

/** Runs Git with settings that neither the user's environment nor a repository can change. */
export function createGit(source: Environment): Git {
  const env = childEnv(source, {
    allow: ['PATH', 'HOME', 'XDG_CONFIG_HOME'],
    set: {
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_LITERAL_PATHSPECS: '1',
    },
  });

  function start(
    place: GitPlace,
    settings: readonly string[],
    args: readonly string[],
    { input = '', allow = [], env: more }: GitOptions = {},
  ): Promise<GitOutput> {
    const where =
      typeof place === 'string'
        ? []
        : [`--git-dir=${place.gitDir}`, `--work-tree=${place.workTree}`];
    const all = [...where, ...settings.flatMap((s) => ['-c', s]), ...args];
    return new Promise((resolve, reject) => {
      const child = execFile(
        'git',
        all,
        {
          cwd: typeof place === 'string' ? place : place.cwd,
          env: { ...env, ...more },
          encoding: 'buffer',
          maxBuffer: MAX_OUTPUT,
        },
        (error, stdout, stderr) => {
          const code = error ? (error.code ?? null) : 0;
          if (typeof code === 'number' && (code === 0 || allow.includes(code))) {
            resolve({ code, stdout });
          } else {
            const text = stderr.toString('utf8') || (error?.message ?? '');
            reject(new GitError(code, args[0] ?? '', text));
          }
        },
      );
      // Git may end without reading everything.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    });
  }

  /**
   * A file in the repository chooses a filter by name, and the program behind the name comes from
   * the user's configuration. Empty commands mean that content is taken as it is.
   */
  async function withoutFilters(place: GitPlace): Promise<Record<string, string>> {
    const { stdout } = await start(
      place,
      [],
      ['config', '-z', '--name-only', '--get-regexp', '^filter\\.'],
      { allow: [1] },
    );
    const drivers = new Set(
      stdout
        .toString('utf8')
        .split('\0')
        .flatMap((key) => /^filter\.([\s\S]+)\.[^.]+$/.exec(key)?.[1] ?? []),
    );
    // Not with `-c`, which splits at the first "=", and a name may contain one.
    const settings = [...drivers].flatMap((name) => [
      [`filter.${name}.clean`, ''],
      [`filter.${name}.smudge`, ''],
      [`filter.${name}.process`, ''],
      [`filter.${name}.required`, 'false'],
    ]);
    return Object.fromEntries([
      ['GIT_CONFIG_COUNT', String(settings.length)],
      ...settings.flatMap(([key, value], i) => [
        [`GIT_CONFIG_KEY_${i}`, key],
        [`GIT_CONFIG_VALUE_${i}`, value],
      ]),
    ]) as Record<string, string>;
  }

  const git: Git = {
    async run(place, args, options) {
      const env = { ...(await withoutFilters(place)), ...options?.env };
      return start(place, SETTINGS, args, { ...options, env });
    },
    async text(place, args, options) {
      const { stdout } = await git.run(place, args, options);
      return stdout.toString('utf8').replace(/\n$/, '');
    },
  };
  return git;
}
