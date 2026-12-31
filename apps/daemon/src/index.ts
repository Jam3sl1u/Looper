import type { Connection } from '@reviewloop/contracts';
import { openRuntime, type RuntimeOptions } from '@reviewloop/runtime';
import fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { refuse } from './auth.js';
import { addDashboard, DASHBOARD_PUBLIC } from './dashboard.js';
import { createDashboardAuth } from './dashboard-auth.js';
import { removeConnection, writeConnection } from './connection-file.js';
import { HttpError, toApiError } from './errors.js';
import { addRoutes } from './routes.js';

const MAX_BODY_BYTES = 1024 * 1024;
const PUBLIC: ReadonlySet<string> = new Set(['/api/v1/health', ...DASHBOARD_PUBLIC]);

export interface Daemon {
  readonly connection: Connection;
  /** Ends when the daemon has ended. Rejects if the engine failed. */
  readonly ended: Promise<void>;
  /** Stops cleanly. Unfinished reviews go on with the next start. */
  stop(): void;
}

/** Runs the engine and its API. Fails if one is running already for this user. */
export async function startDaemon(options: RuntimeOptions): Promise<Daemon> {
  const runtime = openRuntime(options);
  const stopping = new AbortController();
  const stop = (): void => {
    stopping.abort();
  };
  const token = randomBytes(32).toString('hex');
  let port = 0;
  const dashboard = createDashboardAuth();
  // Cookies are the same for all ports, so a daemon of another user would replace ours.
  const cookieName = (): string => `reviewloop-${port}`;
  const isDashboard = (headers: IncomingHttpHeaders): boolean =>
    dashboard.isSignedIn(headers, cookieName());

  const app = fastify({ bodyLimit: MAX_BODY_BYTES, forceCloseConnections: true });
  app.addHook('onRequest', (request, reply, done) => {
    // Text of others must never become a page.
    reply.header('X-Content-Type-Options', 'nosniff');
    const own = { port, token, isDashboard };
    const refusal = refuse(request.headers, own, PUBLIC.has(request.url));
    if (refusal === null) done();
    else if (refusal === 'UNAUTHENTICATED') done(new HttpError(401, refusal, 'sign in first'));
    else done(new HttpError(403, refusal, 'this request does not come from a client'));
  });
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'NOT_FOUND', 'there is no such route');
  });
  app.setErrorHandler((error, request, reply) => {
    const { status, body } = toApiError(error, request.id);
    if (status === 500) runtime.logError('api.failed', error);
    return reply.code(status).send(body);
  });
  await app.register(
    (routes, _, done) => {
      addRoutes(routes, runtime, { stop, signal: stopping.signal });
      done();
    },
    { prefix: '/api/v1' },
  );

  addDashboard(app, dashboard, cookieName);

  try {
    await app.listen({ host: '127.0.0.1', port: 0 });
  } catch (error) {
    await runtime.close();
    throw error;
  }
  port = (app.server.address() as AddressInfo).port;
  const connection: Connection = { version: 1, port, pid: process.pid, token };
  writeConnection(runtime.dataDir, connection);

  const run = async (): Promise<void> => {
    try {
      await runtime.serve(stopping.signal);
    } finally {
      stop();
      removeConnection(runtime.dataDir, connection);
      await app.close();
      await runtime.close();
    }
  };
  return { connection, ended: run(), stop };
}
