import { describe, expect, it } from 'vitest';
import { createDashboardAuth } from '../src/dashboard-auth.js';

const NAME = 'reviewloop-4000';

function setup() {
  let time = 0;
  const auth = createDashboardAuth(() => time);
  return {
    auth,
    wait: (ms: number) => (time += ms),
    signIn: () => auth.exchange(auth.createCode()) ?? expect.fail('no session'),
    isIn: (cookie: string, csrf?: string) =>
      auth.isSignedIn({ cookie, ...(csrf !== undefined && { 'x-reviewloop-csrf': csrf }) }, NAME),
  };
}

describe('signing in to the dashboard', () => {
  it('works once with each code', () => {
    const { auth } = setup();
    const [code, other] = [auth.createCode(), auth.createCode()];
    expect(auth.exchange(code)).not.toBeNull();
    expect(auth.exchange(code)).toBeNull();
    expect(auth.exchange('')).toBeNull();
    expect(auth.exchange(other)).not.toBeNull();
  });

  it('works for a minute', () => {
    const { auth, wait } = setup();
    const code = auth.createCode();
    wait(60_000);
    expect(auth.exchange(code)).toBeNull();
  });

  it('needs the cookie and the second secret, of the same session', () => {
    const { signIn, isIn } = setup();
    const [mine, other] = [signIn(), signIn()];
    expect(isIn(`a=1; ${NAME}=${mine.cookie}; b=2`, mine.csrf)).toBe(true);
    expect(isIn(`${NAME}=${mine.cookie}`)).toBe(false);
    expect(isIn(`${NAME}=${mine.cookie}`, other.csrf)).toBe(false);
    expect(isIn('', mine.csrf)).toBe(false);
    expect(isIn(`reviewloop-4001=${mine.cookie}`, mine.csrf)).toBe(false);
    expect(isIn(`${NAME}=${mine.csrf}`, mine.csrf)).toBe(false);
  });

  it('ends after 12 hours', () => {
    const { signIn, isIn, wait } = setup();
    const { cookie, csrf } = signIn();
    wait(12 * 60 * 60_000 - 1);
    expect(isIn(`${NAME}=${cookie}`, csrf)).toBe(true);
    wait(1);
    expect(isIn(`${NAME}=${cookie}`, csrf)).toBe(false);
  });
});
