import type { ProviderErrorKind } from '@reviewloop/contracts';
import { ProviderError } from '@reviewloop/core/ports';

// Codex reports errors as text only. These are codes and phrases of version 0.180.0.
const KNOWN: readonly (readonly [ProviderErrorKind, RegExp])[] = [
  [
    'NOT_AUTHENTICATED',
    /token_expired|refresh token|not logged in|401 Unauthorized|please (log|sign) in/i,
  ],
  [
    'RATE_LIMITED',
    /usage_limit_reached|rate_limit_exceeded|hit your usage limit|429 Too Many Requests/i,
  ],
  [
    'MODEL_UNAVAILABLE',
    /model_not_found|usage_not_included|model is not supported|model .{1,80} does not exist/i,
  ],
  [
    'TRANSIENT',
    /server_overloaded|at capacity|stream disconnected before completion|exceeded retry limit|50[0234] [A-Z]/i,
  ],
];
const MAX_MESSAGE = 600;

/** Makes sense of an error. What is not known is not guessed: `PROVIDER_ERROR` stops the job. */
export function classifyCodexError(
  text: string,
  redact: (text: string) => string,
  cause?: unknown,
): ProviderError {
  const kind = KNOWN.find(([, pattern]) => pattern.test(text))?.[0] ?? 'PROVIDER_ERROR';
  const clean = redact(text).replace(/\s+/g, ' ').trim();
  // The end of the output of a program says more than its beginning.
  const short = clean.length > MAX_MESSAGE ? `… ${clean.slice(-MAX_MESSAGE)}` : clean;
  return new ProviderError(kind, `Codex: ${short === '' ? 'unknown error' : short}`, { cause });
}
