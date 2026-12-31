import type { ApiError, ApiErrorCode } from '@reviewloop/contracts';
import {
  ConfigError,
  EngineError,
  RuntimeError,
  StartError,
  StorageError,
  WorkspaceError,
} from '@reviewloop/runtime';
import { ZodError } from 'zod';

/** An error of the API itself. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** The state of something does not allow it now. Everything else with a code is a wrong request. */
const CONFLICTS: ReadonlySet<string> = new Set([
  'ILLEGAL_TRANSITION',
  'ALREADY_ANSWERED',
  'ALREADY_DECIDED',
  'SUBJECT_CHANGED',
  'REMEDY_REQUIRED',
  'NO_CHECKPOINT',
  'AMBIGUOUS_STATE',
  'TARGET_MOVED',
  'WORKSPACE_DIRTY',
  'CONFLICT',
]);

interface Answer {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

function explain(error: unknown): Answer {
  if (error instanceof HttpError) return error;
  if (error instanceof ZodError) {
    const [issue] = error.issues;
    const message = issue ? `${issue.path.join('.')}: ${issue.message}` : 'malformed';
    return { status: 400, code: 'MALFORMED_REQUEST', message };
  }
  if (error instanceof RuntimeError) {
    return { status: 404, code: 'NOT_FOUND', message: error.message };
  }
  if (error instanceof StartError) {
    const { code, message, notice } = error;
    if (code === 'INVALID_JOB_ID') return { status: 400, code: 'MALFORMED_REQUEST', message };
    return { status: 409, code, message, ...(notice && { details: { notice } }) };
  }
  if (error instanceof EngineError || error instanceof WorkspaceError) {
    const { code, message } = error;
    return { status: code === 'NOT_FOUND' ? 404 : CONFLICTS.has(code) ? 409 : 422, code, message };
  }
  if (error instanceof ConfigError) {
    return { status: 422, code: 'INVALID_CONFIG', message: error.message };
  }
  if (error instanceof StorageError && error.code === 'VERSION_CONFLICT') {
    return { status: 409, code: 'VERSION_CONFLICT', message: 'something changed meanwhile' };
  }
  // Errors of the web server about the request, such as a body that is too large.
  const status = (error as { statusCode?: unknown }).statusCode;
  if (error instanceof Error && typeof status === 'number' && status >= 400 && status < 500) {
    const code = status === 413 ? 'PAYLOAD_TOO_LARGE' : 'MALFORMED_REQUEST';
    return { status, code, message: error.message };
  }
  // What went wrong inside is for the log, not for a client.
  return { status: 500, code: 'INTERNAL', message: 'unexpected error, see the log of ReviewLoop' };
}

export function toApiError(error: unknown, requestId: string): { status: number; body: ApiError } {
  const { status, code, message, details } = explain(error);
  return {
    status,
    body: {
      schemaVersion: '1.0',
      code,
      message,
      retryable: code === 'VERSION_CONFLICT',
      ...(details && { details }),
      requestId,
    },
  };
}
