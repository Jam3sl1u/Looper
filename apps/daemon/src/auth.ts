import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export type Refusal = 'UNAUTHENTICATED' | 'FORBIDDEN_ORIGIN';

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

export interface Own {
  readonly port: number;
  readonly token: string;
  /** Whether the page of the dashboard sent this, after the user signed in. */
  readonly isDashboard: (headers: IncomingHttpHeaders) => boolean;
}

/**
 * Why a request is refused, or null. Any website can make a browser send requests to this port: the
 * token stops them, `Host` stops one that points its own name at us, and a browser says in `Origin`
 * when another page sends something. Our own page never has the token, only a session.
 */
export function refuse(
  headers: IncomingHttpHeaders,
  { port, token, isDashboard }: Own,
  isPublic: boolean,
): Refusal | null {
  const { host = '', origin, authorization } = headers;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return 'FORBIDDEN_ORIGIN';
  if (origin !== undefined && origin !== `http://${host}`) return 'FORBIDDEN_ORIGIN';
  if (isPublic) return null;
  const isAllowed =
    origin === undefined && authorization !== undefined
      ? // Hashes have the same length, so the time says nothing about the token.
        timingSafeEqual(digest(authorization), digest(`Bearer ${token}`))
      : isDashboard(headers);
  return isAllowed ? null : 'UNAUTHENTICATED';
}
