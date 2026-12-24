export type ConfigErrorCode =
  | 'FILE_UNREADABLE'
  | 'FILE_TOO_LARGE'
  | 'INVALID_YAML'
  | 'INVALID_CONFIG'
  | 'INVALID_NAME'
  | 'PROFILE_NOT_FOUND'
  | 'PROFILE_SHADOWED'
  | 'PROMPT_NOT_FOUND'
  | 'INVALID_PROMPT';

export interface ConfigIssue {
  /** File path, or a label such as "flags". */
  readonly source: string;
  /** Dotted path of the setting, empty for the whole file. */
  readonly path: string;
  readonly line: number | null;
  /** Never contains a configured value: someone may have pasted a secret. */
  readonly message: string;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';

  constructor(
    readonly code: ConfigErrorCode,
    readonly issues: readonly ConfigIssue[],
  ) {
    super(
      issues
        .map(({ source, path, line, message }) => {
          const place = line === null ? source : `${source}:${line}`;
          return path === '' ? `${place}: ${message}` : `${place}: ${path}: ${message}`;
        })
        .join('\n'),
    );
  }
}
