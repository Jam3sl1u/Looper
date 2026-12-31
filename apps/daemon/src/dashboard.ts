import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { DashboardAuth } from './dashboard-auth.js';
import { HttpError } from './errors.js';

const DIR = fileURLToPath(new URL('../../dashboard/out/', import.meta.url));
const FILES = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/app.css': ['app.css', 'text/css'],
} as const;
const SESSION = '/api/v1/dashboard/session';

/** What a page may have before it has signed in. Nothing here is about the user. */
export const DASHBOARD_PUBLIC: ReadonlySet<string> = new Set([...Object.keys(FILES), SESSION]);

/** Only our own files, nothing inline, and in no frame of another page. */
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
};

export function addDashboard(
  app: FastifyInstance,
  auth: DashboardAuth,
  cookieName: () => string,
): void {
  for (const [path, [name, type]] of Object.entries(FILES)) {
    app.get(path, async (_, reply) => {
      const content = await readFile(join(DIR, name)).catch(() => {
        throw new HttpError(404, 'NOT_FOUND', 'the dashboard was not built');
      });
      return reply.headers(HEADERS).type(`${type}; charset=utf-8`).send(content);
    });
  }
  app.post('/api/v1/dashboard/codes', () => ({ code: auth.createCode() }));
  app.post(SESSION, (request, reply) => {
    const session = auth.exchange(z.object({ code: z.string() }).parse(request.body).code);
    if (!session)
      throw new HttpError(401, 'UNAUTHENTICATED', 'this address was used or is too old');
    const { cookie, csrf } = session;
    return reply
      .header('Set-Cookie', `${cookieName()}=${cookie}; Path=/; HttpOnly; SameSite=Strict`)
      .send({ csrf });
  });
}
