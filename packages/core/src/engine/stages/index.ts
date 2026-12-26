import type { StageHandler } from '../types.js';
import type { Stage } from '@reviewloop/contracts';
import { baseline, validate } from './checks.js';
import { verify } from './final.js';
import { implement } from './implement.js';
import { plan } from './plan.js';
import { authenticate, initialize, prepareWorktree } from './prepare.js';
import { followUpReview, initialReview } from './review.js';

export const STAGE_HANDLERS: Readonly<Record<Stage, StageHandler>> = {
  INITIALIZING: initialize,
  AUTHENTICATING: authenticate,
  PREPARING_WORKTREE: prepareWorktree,
  BASELINE_VALIDATION: baseline,
  INITIAL_REVIEW: initialReview,
  PLANNING: plan,
  IMPLEMENTING: implement,
  VALIDATING: validate,
  FOLLOW_UP_REVIEW: followUpReview,
  FINAL_VERIFICATION: verify,
};
