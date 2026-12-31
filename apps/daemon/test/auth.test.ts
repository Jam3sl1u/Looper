import { describe, expect, it } from 'vitest';
import { refuse } from '../src/auth.js';

const own = { port: 4000, token: 'a'.repeat(64) };
const good = { host: '127.0.0.1:4000', authorization: `Bearer ${own.token}` };

describe('a request', () => {
  it('of a client is let in', () => {
    expect(refuse(good, own, false)).toBeNull();
    expect(refuse({ ...good, host: 'localhost:4000' }, own, false)).toBeNull();
  });

  it.each([
    ['no token', undefined],
    ['another token', `Bearer ${'b'.repeat(64)}`],
    ['a part of the token', `Bearer ${'a'.repeat(63)}`],
    ['another scheme', `Basic ${'a'.repeat(64)}`],
  ])('with %s is refused, except for the health check', (_, authorization) => {
    const headers = { host: good.host, ...(authorization !== undefined && { authorization }) };
    expect(refuse(headers, own, false)).toBe('UNAUTHENTICATED');
    expect(refuse(headers, own, true)).toBeNull();
  });

  it.each([undefined, 'evil.example:4000', '127.0.0.1:4001', '127.0.0.1', '127.0.0.1:4000.evil'])(
    'for the host %s is refused, even with the token',
    (host) => {
      const headers = { authorization: good.authorization, ...(host !== undefined && { host }) };
      expect(refuse(headers, own, false)).toBe('FORBIDDEN_ORIGIN');
      expect(refuse(headers, own, true)).toBe('FORBIDDEN_ORIGIN');
    },
  );

  it.each(['https://evil.example', 'null', 'http://127.0.0.1:4000'])(
    'of a page from %s is refused, even with the token',
    (origin) => {
      expect(refuse({ ...good, origin }, own, false)).toBe('FORBIDDEN_ORIGIN');
    },
  );
});
