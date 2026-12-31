import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export type Refusal = 'UNAUTHENTICATED' | 'FORBIDDEN_ORIGIN';

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

/**
 * Why a request is refused, or null. Any website can make a browser send requests to this port: the
 * token stops them, `Host` stops one that points its own name at us, and a browser always sends
 * `Origin`, which none of our clients does.
 */
export function refuse(
  headers: IncomingHttpHeaders,
  { port, token }: { readonly port: number; readonly token: string },
  isPublic: boolean,
): Refusal | null {
  const { host, origin, authorization = '' } = headers;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return 'FORBIDDEN_ORIGIN';
  if (origin !== undefined) return 'FORBIDDEN_ORIGIN';
  if (isPublic) return null;
  // Hashes have the same length, so the time says nothing about the token.
  return timingSafeEqual(digest(authorization), digest(`Bearer ${token}`))
    ? null
    : 'UNAUTHENTICATED';
}
