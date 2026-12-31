import type { NotificationKind } from '@reviewloop/contracts';
import type { Clock, OutboxRecord, Store } from '@reviewloop/core/ports';
import { basename } from 'node:path';

export interface Notification {
  readonly title: string;
  readonly text: string;
}
/** Shows a notification. Rejects if that is not possible. */
export type Notifier = (notification: Notification, signal: AbortSignal) => Promise<void>;

export interface DeliveryDeps {
  readonly store: Pick<Store, 'jobs' | 'jobConfigs' | 'outbox' | 'repositories'>;
  readonly clock: Clock;
  readonly notify: Notifier;
}

const POLL_MS = 1000;
const BATCH = 20;
const MAX_TRIES = 5;
const FIRST_RETRY_MS = 5000;

const TEXTS: Readonly<Record<NotificationKind, string>> = {
  QUESTION: 'has a question for you.',
  APPROVAL: 'needs your approval.',
  RATE_LIMITED: 'is waiting for a usage limit.',
  BLOCKED: 'is blocked and needs you.',
  FAILED: 'failed.',
  READY: 'is ready.',
  STALE: 'is out of date, because a branch moved.',
};
const SETTINGS: Readonly<Record<NotificationKind, string>> = {
  QUESTION: 'onHumanInput',
  APPROVAL: 'onHumanInput',
  RATE_LIMITED: 'onRateLimit',
  BLOCKED: 'onFailure',
  FAILED: 'onFailure',
  READY: 'onCompletion',
  STALE: 'onFailure',
};

/** Shown on a lock screen, maybe. So it says which review, and nothing about code or findings. */
function describe({ store }: DeliveryDeps, { jobId, kind }: OutboxRecord): Notification | null {
  const job = store.jobs.get(jobId);
  const repository = job && store.repositories.get(job.repositoryId);
  const config = job && store.jobConfigs.get(job.configHash);
  if (!repository || !config) return null;
  const { notifications } = (JSON.parse(config.json) as { config: { notifications?: unknown } })
    .config;
  if ((notifications as Record<string, unknown> | undefined)?.[SETTINGS[kind]] === false) {
    return null;
  }
  return {
    title: 'ReviewLoop',
    text: `The review of ${basename(repository.rootPath)} ${TEXTS[kind]}`,
  };
}

/** Sends what is due. One that cannot be shown is tried again later, and then given up. */
export async function deliverDue(deps: DeliveryDeps, signal: AbortSignal): Promise<void> {
  const { store, clock, notify } = deps;
  for (const record of store.outbox.claimDue(clock.now(), BATCH)) {
    try {
      const notification = describe(deps, record);
      if (notification) await notify(notification, signal);
      store.outbox.markSent(record.id, clock.now());
    } catch {
      const isLast = record.tries >= MAX_TRIES;
      const delay = FIRST_RETRY_MS * 2 ** (record.tries - 1);
      store.outbox.markUndelivered(record.id, isLast ? null : clock.now() + delay);
    }
  }
}

/**
 * Delivers until the signal is aborted, and once more after that. Clients see the state of a job
 * anyway, so a notification that is lost is no loss of information.
 */
export async function runDelivery(deps: DeliveryDeps, signal: AbortSignal): Promise<void> {
  // A crash while sending: it may appear twice, but never not at all.
  deps.store.outbox.requeueInterrupted();
  const never = new AbortController().signal;
  while (!signal.aborted) {
    await deliverDue(deps, never);
    await deps.clock.sleep(POLL_MS, signal).catch(() => undefined);
  }
  await deliverDue(deps, never);
}
