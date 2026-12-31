import type {
  AnswerRequest,
  ApiError,
  ApplyRequest,
  ApplyResponse,
  ApprovalDecisionRequest,
  ChangedFiles,
  ClientKind,
  DiscardRequest,
  EventEnvelope,
  JobDetails,
  JobHistory,
  JobSummary,
  ResumeRequest,
  StartJobRequest,
  StartJobResponse,
} from '@reviewloop/contracts';

/** The daemon refused something. `code` is an `ApiErrorCode`, or a newer one. */
export class ApiFailure extends Error {
  override readonly name = 'ApiFailure';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
  }
}

/** Nobody answers. */
export class DaemonUnreachable extends Error {
  override readonly name = 'DaemonUnreachable';
}

export interface Address {
  /** Without a slash at the end. */
  readonly baseUrl: string;
  readonly headers: Readonly<Record<string, string>>;
}
export interface ClientOptions {
  readonly client: ClientKind;
  /** Asked before every request, because a daemon that starts again has another port and token. */
  readonly locate: () => Address | Promise<Address>;
}

/** An event, or `null`: the client must load everything again. */
export type StreamItem = EventEnvelope | null;

/** Whether everything that a review needs is here. */
export interface Doctor {
  readonly ok: boolean;
  readonly items: readonly {
    readonly name: string;
    readonly status: 'ok' | 'warning' | 'failed';
    readonly message: string;
    readonly remedy: string | null;
  }[];
}

const RECONNECT_MS = 1000;

/** Messages of a stream of server-sent events. */
async function* messagesOf(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<Readonly<Record<string, string>>> {
  const decoder = new TextDecoder();
  let rest = '';
  // Not `for await`, which not every browser can do with a stream.
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      rest += decoder.decode(value, { stream: true });
      const blocks = rest.split('\n\n');
      rest = blocks.pop() ?? '';
      for (const block of blocks) {
        const fields = block.split('\n').flatMap((line) => {
          const at = line.indexOf(': ');
          return at > 0 ? [[line.slice(0, at), line.slice(at + 2)] as const] : [];
        });
        if (fields.length > 0) yield Object.fromEntries(fields);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener('abort', end);
  });

export type Client = ReturnType<typeof createClient>;

/** Every request that the daemon understands. Works in Node.js and in browsers. */
export function createClient({ client, locate }: ClientOptions) {
  async function send(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    },
  ): Promise<Response> {
    const { method = 'GET', body, headers, signal } = init;
    const address = await locate();
    let response: Response;
    try {
      response = await fetch(`${address.baseUrl}/api/v1${path}`, {
        method,
        headers: {
          ...address.headers,
          'X-ReviewLoop-Client': client,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        ...(signal && { signal }),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new DaemonUnreachable('ReviewLoop does not answer', { cause: error });
    }
    if (response.ok) return response;
    const problem = (await response.json().catch(() => ({}))) as Partial<ApiError>;
    throw new ApiFailure(
      response.status,
      problem.code ?? 'INTERNAL',
      problem.message ?? `status ${response.status}`,
      problem.details,
    );
  }
  const get = async <T>(path: string, signal?: AbortSignal): Promise<T> =>
    (await (await send(path, { ...(signal && { signal }) })).json()) as T;
  const text = async (path: string): Promise<string> => (await send(path, {})).text();
  const post = async <T>(path: string, body?: unknown): Promise<T> =>
    (await (await send(path, { method: 'POST', body })).json()) as T;
  const job = (id: string, rest = ''): string => `/jobs/${encodeURIComponent(id)}${rest}`;
  const range = (iteration?: number): string =>
    iteration === undefined ? '' : `?iteration=${iteration}`;

  return {
    health: () => get<{ status: string }>('/health'),
    doctor: () => get<Doctor>('/providers/health'),
    shutdown: () => post<{ status: string }>('/daemon/shutdown'),
    dashboardCode: () => post<{ code: string }>('/dashboard/codes'),
    start: (request: StartJobRequest) => post<StartJobResponse>('/jobs', request),
    list: (limit = 50, cursor?: string) =>
      get<{ items: JobSummary[]; nextCursor: string | null }>(
        `/jobs?limit=${limit}${cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
      ),
    get: (id: string) => get<JobDetails>(job(id)),
    history: (id: string) => get<JobHistory>(job(id, '/history')),
    log: (id: string, sha256: string) => text(job(id, `/logs/${sha256}`)),
    changes: (id: string, iteration?: number) =>
      get<ChangedFiles>(job(id, `/changes${range(iteration)}`)),
    /** Bytes, because a patch keeps the encoding of the files. */
    patch: async (id: string, iteration?: number) =>
      new Uint8Array(await (await send(job(id, `/patch${range(iteration)}`), {})).arrayBuffer()),
    file: (id: string, commit: string, path: string) =>
      text(job(id, `/file?commit=${commit}&path=${encodeURIComponent(path)}`)),
    pause: (id: string) => post<JobDetails>(job(id, '/pause')),
    resume: (id: string, request: ResumeRequest = {}) =>
      post<JobDetails>(job(id, '/resume'), request),
    cancel: (id: string) => post<JobDetails>(job(id, '/cancel')),
    accept: (id: string) => post<JobDetails>(job(id, '/accept')),
    answer: (id: string, questionId: string, request: AnswerRequest) =>
      post<JobDetails>(job(id, `/questions/${encodeURIComponent(questionId)}/answer`), request),
    decide: (id: string, approvalId: string, request: ApprovalDecisionRequest) =>
      post<JobDetails>(job(id, `/approvals/${encodeURIComponent(approvalId)}`), request),
    apply: (id: string, request: ApplyRequest) => post<ApplyResponse>(job(id, '/apply'), request),
    discard: (id: string, request: DiscardRequest) =>
      post<JobDetails>(job(id, '/discard'), request),

    /**
     * Events after a position, without a gap. When the connection breaks, it connects again and
     * goes on. Ends only when the signal is aborted, or with an error of the daemon or of `onLost`,
     * which is called each time.
     */
    async *follow(
      from: { readonly jobId?: string; readonly after?: number },
      signal: AbortSignal,
      onLost?: () => Promise<unknown>,
    ): AsyncGenerator<StreamItem> {
      const path = from.jobId === undefined ? '/events' : job(from.jobId, '/events');
      const isAborted = (): boolean => signal.aborted;
      let last = from.after === undefined ? undefined : String(from.after);
      while (!signal.aborted) {
        try {
          const headers = last === undefined ? {} : { 'Last-Event-ID': last };
          const { body } = await send(path, { headers, signal });
          if (!body) return;
          for await (const message of messagesOf(body)) {
            last = message['id'] ?? last;
            if (message['event'] === 'reset') yield null;
            else if (message['data'] !== undefined) {
              yield JSON.parse(message['data']) as EventEnvelope;
            }
          }
        } catch (error) {
          if (error instanceof ApiFailure) throw error;
          // Else the connection broke, or the daemon starts again.
        }
        await pause(RECONNECT_MS, signal);
        if (!isAborted()) await onLost?.();
      }
    },
  };
}
