import {
  AnswerRequest,
  ApplyRequest,
  ApprovalDecisionRequest,
  ClientKind,
  DiscardRequest,
  GitObjectId,
  ResumeRequest,
  Sha256,
  StartJobRequest,
} from '@reviewloop/contracts';
import type { Actor, Runtime } from '@reviewloop/runtime';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError } from './errors.js';
import { streamEvents } from './sse.js';

const JobParams = z.object({ jobId: z.string() });
const Position = z.coerce.number().int().nonnegative();
const Range = z.object({ iteration: z.coerce.number().int().positive().optional() });

/** Who asks. The API is for one user, so only the program differs. */
const actorOf = (request: FastifyRequest): Actor => ({
  actor: 'user',
  client: ClientKind.catch('cli').parse(request.headers['x-reviewloop-client']),
});
const jobOf = (request: FastifyRequest): string => JobParams.parse(request.params).jobId;

export function addRoutes(
  app: FastifyInstance,
  runtime: Runtime,
  { stop, signal }: { readonly stop: () => void; readonly signal: AbortSignal },
): void {
  app.get('/health', () => ({ status: 'ok' }));
  app.get('/providers/health', () => runtime.doctor(signal));
  app.post('/daemon/shutdown', (_, reply) => {
    // After the answer has left.
    reply.raw.once('finish', stop);
    return reply.code(202).send({ status: 'stopping' });
  });

  app.post('/jobs', async (request, reply) => {
    const job = await runtime.start(StartJobRequest.parse(request.body), actorOf(request));
    return reply.code(201).send(job);
  });
  app.get('/jobs', (request) => {
    const { limit, cursor } = z
      .object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        cursor: z.string().optional(),
      })
      .parse(request.query);
    const items = runtime.list({ limit, ...(cursor !== undefined && { before: cursor }) });
    return { items, nextCursor: items.length === limit ? (items.at(-1)?.id ?? null) : null };
  });
  app.get('/jobs/:jobId', (request) => runtime.details(jobOf(request)));
  app.get('/jobs/:jobId/history', (request) => runtime.history(jobOf(request)));
  app.get('/jobs/:jobId/logs/:sha256', (request, reply) => {
    const { sha256 } = z.object({ sha256: Sha256 }).parse(request.params);
    return reply.type('text/plain; charset=utf-8').send(runtime.log(jobOf(request), sha256));
  });
  app.get('/jobs/:jobId/changes', (request) =>
    runtime.changes(jobOf(request), Range.parse(request.query).iteration),
  );
  app.get('/jobs/:jobId/patch', async (request, reply) => {
    const patch = await runtime.patch(jobOf(request), Range.parse(request.query).iteration);
    return reply.type('text/plain; charset=utf-8').send(patch);
  });
  app.get('/jobs/:jobId/file', async (request, reply) => {
    const { commit, path } = z
      .object({ commit: GitObjectId, path: z.string().min(1) })
      .parse(request.query);
    const text = await runtime.file(jobOf(request), commit, path);
    if (text === null) throw new HttpError(404, 'NOT_FOUND', `there is no text file ${path}`);
    return reply.type('text/plain; charset=utf-8').send(text);
  });

  app.post('/jobs/:jobId/pause', (request) => runtime.pause(jobOf(request), actorOf(request)));
  app.post('/jobs/:jobId/resume', (request) => {
    const { remedy } = ResumeRequest.parse(request.body ?? {});
    return runtime.resume(jobOf(request), remedy, actorOf(request));
  });
  app.post('/jobs/:jobId/cancel', (request) => runtime.cancel(jobOf(request), actorOf(request)));
  app.post('/jobs/:jobId/accept', (request) => runtime.accept(jobOf(request), actorOf(request)));
  app.post('/jobs/:jobId/questions/:questionId/answer', (request) => {
    const { questionId } = z.object({ questionId: z.string() }).parse(request.params);
    const { choiceId = null, text = null } = AnswerRequest.parse(request.body);
    return runtime.answer(jobOf(request), questionId, { choiceId, text }, actorOf(request));
  });
  app.post('/jobs/:jobId/approvals/:approvalId', (request) => {
    const { approvalId } = z.object({ approvalId: z.string() }).parse(request.params);
    const { decision, subjectHash, reason = null } = ApprovalDecisionRequest.parse(request.body);
    const decided = { decision, subjectHash, reason };
    return runtime.decide(jobOf(request), approvalId, decided, actorOf(request));
  });
  app.post('/jobs/:jobId/apply', (request) => {
    const { mode, targetRef, expectedTargetCommit } = ApplyRequest.parse(request.body);
    const wanted = { mode, targetRef, expectedTargetCommit };
    return runtime.apply(jobOf(request), wanted, actorOf(request));
  });
  app.post('/jobs/:jobId/discard', (request) => {
    const { branch } = DiscardRequest.parse(request.body);
    return runtime.discard(jobOf(request), branch, actorOf(request));
  });

  /** Where to go on: what the client saw last, or now. */
  const after = (request: FastifyRequest): number | null =>
    Position.nullable()
      .catch(null)
      .parse(
        request.headers['last-event-id'] ??
          (request.query as Record<string, unknown>)['after'] ??
          null,
      );
  app.get('/events', async (request, reply) => {
    reply.hijack();
    await streamEvents(runtime, reply.raw, { after: after(request) }, signal);
  });
  app.get('/jobs/:jobId/events', async (request, reply) => {
    const { id: jobId } = runtime.details(jobOf(request));
    reply.hijack();
    await streamEvents(runtime, reply.raw, { after: after(request), jobId }, signal);
  });
}
