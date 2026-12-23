import { describe, expect, it } from 'vitest';
import { GitObjectId, ID_PREFIXES, idSchema, Sha256 } from '../src/index.js';

const ulid = '01JFQ3Z8W5N4T6V7X9Y0ABCDEF';

describe('idSchema', () => {
  it('accepts an ID of its own kind only', () => {
    expect(idSchema('job').safeParse(`job_${ulid}`).success).toBe(true);
    expect(idSchema('job').safeParse(`att_${ulid}`).success).toBe(false);
  });

  it.each([
    ['no prefix', ulid],
    ['lower case', `job_${ulid.toLowerCase()}`],
    ['too short', `job_${ulid.slice(1)}`],
    ['over 128 bits', `job_8${ulid.slice(1)}`],
    ['trailing newline', `job_${ulid}\n`],
    ['path traversal', 'job_../../etc/passwd'],
  ])('rejects %s', (_name, value) => {
    expect(idSchema('job').safeParse(value).success).toBe(false);
  });

  it('gives each entity its own prefix', () => {
    const prefixes = Object.values(ID_PREFIXES);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});

describe('hashes', () => {
  it('accepts only full lower-case names', () => {
    expect(GitObjectId.safeParse('a'.repeat(40)).success).toBe(true);
    expect(GitObjectId.safeParse('a'.repeat(64)).success).toBe(true);
    expect(GitObjectId.safeParse('a'.repeat(7)).success).toBe(false);
    expect(GitObjectId.safeParse('HEAD').success).toBe(false);
    expect(Sha256.safeParse('A'.repeat(64)).success).toBe(false);
  });
});
