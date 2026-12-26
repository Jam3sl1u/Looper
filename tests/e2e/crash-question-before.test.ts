import { it } from 'vitest';
import { sweep } from '../support/engine/sweep.js';

it('S05: ends the same after a crash before any step', () => sweep('question', 'before'), 120_000);
