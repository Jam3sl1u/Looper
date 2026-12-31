import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createRedactor, MAX_REDACT_CHARS } from '../src/index.js';

const { redact } = createRedactor();
const long = (n: number) => 'aB3'.repeat(n).slice(0, n);

const join = (...parts: string[]): string => parts.join('');

// Put together here, so that no scanner takes this file for a leak.
const SAMPLES: [string, string][] = [
  ['openai', join('sk-', 'proj', '-', long(40))],
  ['anthropic', join('sk-', 'ant', '-api03-', long(60))],
  ['github', join('gh', 'p', '_', long(36))],
  ['github', join('github_', 'pat', '_', long(60))],
  ['gitlab', join('gl', 'pat', '-', long(20))],
  ['aws', join('AK', 'IA', 'ABCD1234'.repeat(2))],
  ['google', join('AI', 'za', long(35))],
  ['slack', join('xo', 'xb', '-1234567890-', long(20))],
  ['stripe', join('sk_', 'live', '_', long(24))],
  ['npm', join('np', 'm', '_', long(36))],
  ['jwt', join('ey', 'J', long(20), '.ey', 'J', long(30), '.', long(40))],
  [
    'private-key',
    join(
      '-----BEGIN ',
      'RSA',
      ' PRIVATE KEY-----\n',
      long(64),
      '\n-----END ',
      'RSA',
      ' PRIVATE KEY-----',
    ),
  ],
];

describe('redact', () => {
  it.each(SAMPLES)('removes a token of kind %s', (kind, secret) => {
    expect(redact(`before ${secret} after`)).toBe(`before [redacted:${kind}] after`);
    expect(redact(`{"key":"${secret}"}`)).not.toContain(long(16));
  });

  it('removes a private key that is cut off', () => {
    expect(redact(join('x -----BEGIN ', 'EC PRIVATE KEY-----\nabc'))).toBe(
      'x [redacted:private-key]',
    );
  });

  it('removes credentials from headers and URLs, and keeps the rest', () => {
    expect(redact('Authorization: Bearer abcdefgh12345')).toBe(
      'Authorization: Bearer [redacted:authorization]',
    );
    expect(redact('{"authorization": "Basic dXNlcjpwYXNz"}')).toBe(
      '{"authorization": "Basic [redacted:authorization]"}',
    );
    expect(redact('clone https://ada:hunter2@example.com/x.git')).toBe(
      'clone https://ada:[redacted:password]@example.com/x.git',
    );
  });

  it('leaves ordinary text alone', () => {
    const text =
      'const task = "sk-1"; // see https://example.com:8080/a and user@example.com, risk-based-approach';
    expect(redact(text)).toBe(text);
  });

  it('removes values of secret variables of this machine', () => {
    const { redact: mine } = createRedactor({
      DB_PASSWORD: 'correct horse',
      LONGER_SECRET: 'correct horse battery',
      SHORT_TOKEN: 'abc',
      TOKEN_FILE: '/home/ada/token',
      PATH: '/usr/bin:/bin',
    });
    expect(mine('correct horse battery / correct horse / abc / /home/ada/token')).toBe(
      '[redacted:environment] / [redacted:environment] / abc / /home/ada/token',
    );
  });

  it('gives the same result when applied twice', () => {
    const part = fc.oneof(fc.string(), fc.constantFrom(...SAMPLES.map(([, s]) => s)));
    void fc.assert(
      fc.property(fc.array(part), (parts) => {
        const once = redact(parts.join(' '));
        expect(redact(once)).toBe(once);
      }),
    );
  });

  it('cuts very long text, together with a secret at the cut', () => {
    const secret = join('sk-', 'proj-', long(40));
    const text = `${'x '.repeat(MAX_REDACT_CHARS / 2 - 5)}${secret}`;
    const result = redact(text);
    expect(result.length).toBeLessThan(MAX_REDACT_CHARS);
    expect(result).not.toContain('sk-');
  });

  it.each([
    ['ey' + 'J' + 'a'.repeat(9) + '-'],
    ['-----BEGIN PRIVATE KEY-----'],
    ['authorization: '],
    ['a://b:'],
    ['sk-'],
    ['-----BEGIN '],
    ['authorization:    '],
  ])('is fast on a megabyte of %j', (piece) => {
    const text = piece.repeat(Math.ceil(1e6 / piece.length));
    const start = performance.now();
    redact(text);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
