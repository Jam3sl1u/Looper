import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ProviderErrorKind, ReasonCode } from '../src/index.js';

const design = readFileSync(new URL('../../../docs/TECHNICAL_DESIGN.md', import.meta.url), 'utf8');

it('lists the same block reasons as the design document', () => {
  const section = design.slice(
    design.indexOf('### Block reasons'),
    design.indexOf('## 3. Pause, cancel'),
  );
  const documented = [...section.matchAll(/^\| (`.+?`) \|/gm)].flatMap((row) =>
    [...(row[1] ?? '').matchAll(/`([A-Z_]+)`/g)].map((m) => m[1]),
  );
  expect([...documented].sort()).toEqual([...ReasonCode.options].sort());
});

it('can block a job for every provider error that is not handled another way', () => {
  const handledElsewhere = ['RATE_LIMITED', 'TIMEOUT', 'CANCELLED', 'TRANSIENT'];
  const reasons: readonly string[] = ReasonCode.options;
  expect(ProviderErrorKind.options.filter((k) => !reasons.includes(k))).toEqual(handledElsewhere);
});
