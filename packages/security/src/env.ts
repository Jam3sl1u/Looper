/** Variables by name, as in `process.env`. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** What nearly every program needs. A name may end in `*`. */
export const BASE_VARIABLES = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_*',
  'TMPDIR',
] as const;

/** What a program needs to reach the network from behind a proxy. */
export const NETWORK_VARIABLES = [
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((name) => [
    name,
    name.toLowerCase(),
  ]),
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
];

const matches = (name: string, pattern: string): boolean =>
  pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

/**
 * The environment of a child process. It starts empty, so a variable that nobody thought of is
 * left out.
 */
export function childEnv(
  source: Environment,
  options: {
    readonly allow: readonly string[];
    readonly set?: Readonly<Record<string, string>>;
  },
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && options.allow.some((pattern) => matches(name, pattern))) {
      env[name] = value;
    }
  }
  return { ...env, TERM: 'dumb', ...options.set };
}

const BILLING = [
  'ANTHROPIC_*',
  'OPENAI_*',
  'CODEX_API_KEY',
  'CODEX_ACCESS_TOKEN',
  'CLAUDE_CODE_USE_*',
  'CLAUDE_CODE_OAUTH_TOKEN',
];

/** Names of variables that could change who pays or where requests go. Never their values. */
export const billingVariables = (source: Environment): string[] =>
  Object.entries(source)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([name]) => name)
    .filter((name) => BILLING.some((pattern) => matches(name, pattern)))
    .sort();
