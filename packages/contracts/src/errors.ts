import { z } from 'zod';
import { SchemaVersion } from './version.js';

/** Why a job is BLOCKED. Remedies are listed in section 2 of the technical design. */
export const ReasonCode = z.enum([
  'MAX_ITERATIONS',
  'REPEATED_FINDING',
  'FINAL_REVIEW_LIMIT',
  'JOB_TIME_LIMIT',
  'OSCILLATION',
  'BROAD_EDIT',
  'AUTH_MODE_MISMATCH',
  'NOT_AUTHENTICATED',
  'AUTH_AMBIGUOUS',
  'PAID_OVERAGE_DETECTED',
  'MODEL_UNAVAILABLE',
  'EFFORT_UNSUPPORTED',
  'MODEL_SUBSTITUTED',
  'CAPABILITY_MISSING',
  'SANDBOX_UNAVAILABLE',
  'INVALID_AGENT_OUTPUT',
  'PROVIDER_REFUSED',
  'PROVIDER_ERROR',
  'SETUP_FAILED',
  'CHECKS_NOT_CONFIGURED',
  'CHECK_INFRASTRUCTURE',
  'POLICY_VIOLATION',
  'APPROVAL_DENIED',
  'AMBIGUOUS_STATE',
]);
export type ReasonCode = z.infer<typeof ReasonCode>;

export const ProviderErrorKind = z.enum([
  'NOT_AUTHENTICATED',
  'AUTH_MODE_MISMATCH',
  'PAID_OVERAGE_DETECTED',
  'RATE_LIMITED',
  'MODEL_UNAVAILABLE',
  'EFFORT_UNSUPPORTED',
  'MODEL_SUBSTITUTED',
  'PROVIDER_REFUSED',
  'INVALID_AGENT_OUTPUT',
  'TIMEOUT',
  'CANCELLED',
  'TRANSIENT',
  'CAPABILITY_MISSING',
  'SANDBOX_UNAVAILABLE',
  'POLICY_VIOLATION',
  'PROVIDER_ERROR',
]);
export type ProviderErrorKind = z.infer<typeof ProviderErrorKind>;

export const ApiErrorCode = z.enum([
  'MALFORMED_REQUEST',
  'UNAUTHENTICATED',
  'FORBIDDEN_ORIGIN',
  'NOT_FOUND',
  'ILLEGAL_TRANSITION',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'REPOSITORY_BUSY',
  'REMEDY_REQUIRED',
  'ALREADY_ANSWERED',
  'SUBJECT_CHANGED',
  'NO_CHECKPOINT',
  'STALE',
  'TARGET_MOVED',
  'WORKSPACE_DIRTY',
  'CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'RANGE_NOT_SATISFIABLE',
  'INVALID_REF',
  'INVALID_REPOSITORY',
  'INVALID_CONFIG',
  'CAPABILITY_MISSING',
  'TOO_MANY_REQUESTS',
  'NOT_ACCEPTED',
  'ALREADY_DECIDED',
  'REASON_REQUIRED',
  'REMEDY_UNSUPPORTED',
  'INVALID_LIMIT',
  'INVALID_ANSWER',
  'INVALID_TARGET',
  'AMBIGUOUS_STATE',
  'INTERNAL',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

export const ApiError = z.strictObject({
  schemaVersion: SchemaVersion,
  // A string, so that an older client still understands an error with a newer code.
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
  requestId: z.string(),
});
export type ApiError = z.infer<typeof ApiError>;
