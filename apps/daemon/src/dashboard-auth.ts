import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

const CODE_MS = 60_000;
const SESSION_MS = 12 * 60 * 60_000;
export const CSRF_HEADER = 'x-reviewloop-csrf';

const newSecret = (): string => randomBytes(32).toString('hex');
const hash = (text: string): string => createHash('sha256').update(text).digest('hex');

interface Session {
  readonly csrfHash: string;
  readonly endsAt: number;
}

export type DashboardAuth = ReturnType<typeof createDashboardAuth>;

/**
 * Lets the page of the dashboard in. A browser sends our cookie to every port of this machine, so
 * another local server can see it. The page also proves that it has a second secret, which only it
 * can read. Everything is in memory and ends with the daemon.
 */
export function createDashboardAuth(now: () => number = Date.now) {
  const codes = new Map<string, number>();
  const sessions = new Map<string, Session>();

  return {
    /** For the address that `reviewloop dashboard` opens. */
    createCode(): string {
      for (const [code, endsAt] of codes) if (endsAt <= now()) codes.delete(code);
      const code = newSecret();
      codes.set(hash(code), now() + CODE_MS);
      return code;
    },

    /** Both secrets of a new session. Null if the code is wrong, old or was used. */
    exchange(code: string): { readonly cookie: string; readonly csrf: string } | null {
      const endsAt = codes.get(hash(code));
      codes.delete(hash(code));
      if (endsAt === undefined || endsAt <= now()) return null;
      for (const [id, session] of sessions) if (session.endsAt <= now()) sessions.delete(id);
      const [cookie, csrf] = [newSecret(), newSecret()];
      sessions.set(hash(cookie), { csrfHash: hash(csrf), endsAt: now() + SESSION_MS });
      return { cookie, csrf };
    },

    isSignedIn(headers: IncomingHttpHeaders, cookieName: string): boolean {
      const csrf = headers[CSRF_HEADER];
      const cookie = (headers.cookie ?? '')
        .split('; ')
        .find((pair) => pair.startsWith(`${cookieName}=`))
        ?.slice(cookieName.length + 1);
      if (cookie === undefined || typeof csrf !== 'string') return false;
      const session = sessions.get(hash(cookie));
      return (
        session !== undefined &&
        session.endsAt > now() &&
        timingSafeEqual(Buffer.from(session.csrfHash), Buffer.from(hash(csrf)))
      );
    },
  };
}
