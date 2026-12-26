import type { JobState } from '@reviewloop/contracts';
import { SUSPENDED_STATES } from '@reviewloop/contracts';
import type { JobPatch } from '../ports/index.js';
import type { MachineEvent, MachineJob } from './events.js';
import { type Effect, TRANSITIONS } from './table.js';

export type TransitionResult =
  | {
      readonly ok: true;
      readonly id: string;
      readonly to: JobState;
      readonly patch: JobPatch;
      readonly effects: readonly Effect[];
    }
  | {
      readonly ok: false;
      /** No rule for this state and event, or a rule whose precondition does not hold. */
      readonly code: 'ILLEGAL_TRANSITION' | 'GUARD_FAILED';
      readonly message: string;
    };

const isSuspended = (state: JobState): boolean =>
  (SUSPENDED_STATES as readonly JobState[]).includes(state);

/** Decides what an event does to a job. Pure: it reads no clock, no database and no files. */
export function transition(job: MachineJob, event: MachineEvent): TransitionResult {
  const rules = TRANSITIONS.filter(
    (rule) => rule.from.includes(job.state) && rule.events.includes(event.type),
  );
  const problems: string[] = [];
  for (const rule of rules) {
    const problem = rule.guard(job, event);
    if (problem !== null) {
      problems.push(`${rule.id}: ${problem}`);
      continue;
    }
    const to = rule.to === 'resume_state' ? job.resumeState : rule.to;
    if (to === null) throw new Error(`a ${job.state} job has no state to resume`);
    const cleared: JobPatch = isSuspended(to)
      ? { reasonCode: null, reasonDetail: null, retryAt: null }
      : {
          resumeState: null,
          resumeAttemptId: null,
          reasonCode: null,
          reasonDetail: null,
          retryAt: null,
        };
    return {
      ok: true,
      id: rule.id,
      to,
      patch: { ...cleared, ...rule.patch(job, event), state: to },
      effects: rule.effects,
    };
  }
  return rules.length === 0
    ? {
        ok: false,
        code: 'ILLEGAL_TRANSITION',
        message: `${event.type} is not possible in state ${job.state}`,
      }
    : { ok: false, code: 'GUARD_FAILED', message: problems.join('; ') };
}
