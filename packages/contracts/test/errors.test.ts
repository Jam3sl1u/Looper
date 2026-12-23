import { expect, it } from 'vitest';
import { ProviderErrorKind, ReasonCode } from '../src/index.js';
import { section } from './design-doc.js';

it('lists the same block reasons as the design document', () => {
  const documented = [
    ...section('### Block reasons', '## 3. Pause').matchAll(/^\| (`.+?`) \|/gm),
  ].flatMap((row) => [...(row[1] ?? '').matchAll(/`([A-Z_]+)`/g)].map((m) => m[1]));
  expect([...documented].sort()).toEqual([...ReasonCode.options].sort());
});

it('can block a job for every provider error that is not handled another way', () => {
  const handledElsewhere = ['RATE_LIMITED', 'TIMEOUT', 'CANCELLED', 'TRANSIENT'];
  const reasons: readonly string[] = ReasonCode.options;
  expect(ProviderErrorKind.options.filter((k) => !reasons.includes(k))).toEqual(handledElsewhere);
});
