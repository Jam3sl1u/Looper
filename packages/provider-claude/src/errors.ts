import type { SDKAssistantMessageError } from '@anthropic-ai/claude-agent-sdk';
import type { ProviderErrorKind } from '@reviewloop/contracts';

const KINDS: Readonly<Record<SDKAssistantMessageError, ProviderErrorKind>> = {
  authentication_failed: 'NOT_AUTHENTICATED',
  oauth_org_not_allowed: 'NOT_AUTHENTICATED',
  account_on_hold: 'NOT_AUTHENTICATED',
  verification_required: 'NOT_AUTHENTICATED',
  cloud_credential_error: 'NOT_AUTHENTICATED',
  billing_error: 'PAID_OVERAGE_DETECTED',
  rate_limit: 'RATE_LIMITED',
  overloaded: 'TRANSIENT',
  server_error: 'TRANSIENT',
  model_not_found: 'MODEL_UNAVAILABLE',
  invalid_request: 'PROVIDER_ERROR',
  max_output_tokens: 'PROVIDER_ERROR',
  unknown: 'PROVIDER_ERROR',
};

/** Newer versions may send codes that are not in the types. */
export const kindOf = (error: string): ProviderErrorKind =>
  Object.hasOwn(KINDS, error) ? KINDS[error as SDKAssistantMessageError] : 'PROVIDER_ERROR';
