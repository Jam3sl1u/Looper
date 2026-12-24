import type { BillingMode, Effort, ProviderHealth, ReasonCode } from '@reviewloop/contracts';

export interface HealthProblem {
  readonly reason: ReasonCode;
  readonly detail: string;
}

/**
 * Decides from a health report whether an agent may run. Anything that is not clearly right stops
 * the job, because the alternative could cost money or use another model.
 */
export function healthProblem(
  health: ProviderHealth,
  wanted: { readonly billingMode: BillingMode; readonly model: string; readonly effort: Effort },
): HealthProblem | null {
  const { provider, login, billingMode, models, problems } = health;
  if (!health.installed) {
    return { reason: 'CAPABILITY_MISSING', detail: `${provider} is not installed` };
  }
  if (login === 'LOGGED_OUT') {
    return { reason: 'NOT_AUTHENTICATED', detail: `${provider} is not logged in` };
  }
  if (login === 'AMBIGUOUS' || billingMode === null) {
    const more = problems.map(({ message }) => `: ${message}`).join('');
    return {
      reason: 'AUTH_AMBIGUOUS',
      detail: `the login of ${provider} is not recognized${more}`,
    };
  }
  if (billingMode !== wanted.billingMode) {
    return {
      reason: 'AUTH_MODE_MISMATCH',
      detail: `${provider} would bill by ${billingMode}, but ${wanted.billingMode} is configured`,
    };
  }
  if (models === null) return null; // The provider cannot tell. The run itself will.
  const model = models.find((m) => m.id === wanted.model);
  if (!model) {
    return { reason: 'MODEL_UNAVAILABLE', detail: `${provider} does not offer ${wanted.model}` };
  }
  if (!model.efforts.includes(wanted.effort)) {
    return {
      reason: 'EFFORT_UNSUPPORTED',
      detail: `${wanted.model} has no effort level ${wanted.effort}`,
    };
  }
  return null;
}
