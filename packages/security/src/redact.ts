import type { Environment } from './env.js';

/** Longer text is cut. No caller needs that much, and it bounds the work. */
export const MAX_REDACT_CHARS = 4 * 1024 * 1024;
/** Left out at a cut, which may have gone through the middle of a secret. */
const CUT_MARGIN = 8 * 1024;

// Every repetition is bounded or cannot fail after it, so that no text makes matching slow.
const PATTERNS: readonly (readonly [kind: string, pattern: RegExp, replacement?: string])[] = [
  [
    'private-key',
    /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g,
  ],
  ['anthropic', /\bsk-ant-[\w-]{16,}/g],
  ['stripe', /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ['openai', /\bsk-[\w-]{20,}/g],
  ['github', /\b(?:gh[opusr]_[A-Za-z0-9]{36,}|github_pat_\w{40,})/g],
  ['gitlab', /\bglpat-[\w-]{20,}/g],
  ['aws', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['google', /\b(?:AIza[\w-]{35}|ya29\.[\w-]{20,})/g],
  ['slack', /\bxox[a-z]-[\w-]{10,}|\bhooks\.slack\.com\/services\/[\w/]{20,}/g],
  ['npm', /\bnpm_[A-Za-z0-9]{36}/g],
  ['jwt', /\beyJ[\w-]{8,2048}\.eyJ[\w-]{8,4096}\.[\w-]{8,}/g],
  [
    'authorization',
    /(authorization["']?\s{0,4}[:=]\s{0,4}["']?(?:(?:bearer|basic|token)\s{1,4})?)[^\s"',;]{8,}/gi,
    '$1',
  ],
  ['password', /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{0,128}:)[^\s/@]{1,256}(?=@)/gi, '$1'],
];

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE/i;
const NAMES_A_FILE = /_(FILE|PATH|DIR)$/i;
const MIN_SECRET_LENGTH = 8;

export interface Redactor {
  readonly redact: (text: string) => string;
}

/** Removes secrets from text before it is stored or shown. */
export function createRedactor(env: Environment = {}): Redactor {
  const values = Object.entries(env)
    .filter(([name]) => SECRET_NAME.test(name) && !NAMES_A_FILE.test(name))
    .map(([, value]) => value?.trim() ?? '')
    .filter((value) => value.length >= MIN_SECRET_LENGTH)
    // The longest first, so that a secret containing another one disappears completely.
    .sort((a, b) => b.length - a.length);
  return {
    redact(text) {
      const isCut = text.length > MAX_REDACT_CHARS;
      let result = isCut ? text.slice(0, MAX_REDACT_CHARS) : text;
      for (const value of values) result = result.replaceAll(value, '[redacted:environment]');
      for (const [kind, pattern, keep = ''] of PATTERNS) {
        result = result.replace(pattern, `${keep}[redacted:${kind}]`);
      }
      return isCut ? `${result.slice(0, -CUT_MARGIN)}\n[cut]` : result;
    },
  };
}
