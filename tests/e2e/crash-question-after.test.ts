import { it } from 'vitest';
import { sweep } from '../support/engine/sweep.js';

it('S05: ends the same after a crash after any step', () => sweep('question', 'after'), 120_000);
