import { it } from 'vitest';
import { sweep } from '../support/engine/sweep.js';

it('S02: ends the same after a crash after any step', () => sweep('fix', 'after'), 120_000);
