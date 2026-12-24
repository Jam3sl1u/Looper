import { it } from 'vitest';
import { sweep } from '../support/engine/sweep.js';

it('S02: ends the same after a crash before any step', () => sweep('fix', 'before'), 120_000);
