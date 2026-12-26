import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BASE_VARIABLES, billingVariables, childEnv, NETWORK_VARIABLES } from '../src/index.js';

describe('childEnv', () => {
  it('copies only what is listed', () => {
    const source = {
      PATH: '/bin',
      LC_ALL: 'C',
      https_proxy: 'http://proxy',
      ANTHROPIC_API_KEY: 'secret',
      NODE_OPTIONS: '--require evil.js',
      GITHUB_TOKEN: 'secret',
      HOME: undefined,
    };
    const allow = [...BASE_VARIABLES, ...NETWORK_VARIABLES];
    expect(childEnv(source, { allow, set: { CODEX_HOME: '/x' } })).toEqual({
      PATH: '/bin',
      LC_ALL: 'C',
      https_proxy: 'http://proxy',
      TERM: 'dumb',
      CODEX_HOME: '/x',
    });
  });

  it('never lets an unlisted name through', () => {
    void fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.string()), (source) => {
        const env = childEnv({ ...source, PATH: 'p' }, { allow: ['PATH'] });
        expect(Object.keys(env).sort()).toEqual(['PATH', 'TERM']);
      }),
    );
  });
});

it('billingVariables names what could change the bill, without values', () => {
  const names = billingVariables({
    OPENAI_BASE_URL: 'http://x',
    ANTHROPIC_API_KEY: 'secret',
    CLAUDE_CODE_USE_BEDROCK: '1',
    ANTHROPIC_MODEL: '',
    PATH: '/bin',
  });
  expect(names).toEqual(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'OPENAI_BASE_URL']);
});
