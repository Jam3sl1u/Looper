import {
  createPromptRenderer,
  freezeJobConfig,
  listProfiles,
  loadConfig,
  loadPrompts,
} from '@reviewloop/config';
import { AgentRole } from '@reviewloop/contracts';
import { parseJobConfig, type PromptRenderer, type PromptRequest } from '@reviewloop/core/ports';
import { describe, expect, it } from 'vitest';

const configDir = '/does/not/exist';
const load = (profile: string) => {
  const resolved = loadConfig({
    configDir,
    profile,
    repositoryFile:
      'version: 1\nchecks:\n  - { name: test, argv: [npm, test] }\nsetup:\n  - { name: i, argv: [npm, ci] }\n',
  });
  const prompts = loadPrompts({ configDir, agents: resolved.config.agents });
  return { resolved, prompts, frozen: freezeJobConfig(resolved, prompts) };
};

describe('configuration', () => {
  it.each(listProfiles({ configDir }).map((p) => p.name))(
    'of profile %s gives the engine what it reads',
    (profile) => {
      const { resolved, prompts, frozen } = load(profile);
      const parsed = parseJobConfig(frozen.json);
      // Nothing that the engine knows about is lost or changed.
      expect(resolved.config).toMatchObject(parsed.config);
      expect(parsed.prompts.planning).toBe(prompts.planning.sha256);
      expect(Object.keys(parsed.prompts).sort()).toEqual(
        [...AgentRole.options, 'constraints'].sort(),
      );
    },
  );

  it('that is damaged is refused with the name of the setting', () => {
    expect(() => parseJobConfig('{')).toThrow('not JSON');
    const { frozen } = load('standard');
    const damaged = frozen.json.replace('"maxFinalReviews":2', '"maxFinalReviews":"2"');
    expect(() => parseJobConfig(damaged)).toThrow('config.limits.maxFinalReviews');
  });
});

describe('prompts', () => {
  const renderer: PromptRenderer = createPromptRenderer({ token: () => 'TOKEN' });
  const { prompts } = load('standard');

  it.each(AgentRole.options)('render for %s', (role) => {
    const request: PromptRequest = {
      role,
      prompt: prompts[role].content,
      constraints: prompts.constraints.content,
      variables: {
        iteration: 1,
        maxIterations: 5,
        sourceCommit: 'a'.repeat(40),
        baseCommit: 'b'.repeat(40),
        mergeBase: 'c'.repeat(40),
        minimumSeverity: 'MEDIUM',
      },
      context: 'CONTEXT',
      untrusted: [{ title: 'diff', content: 'DIFF' }],
    };
    const { system, task } = renderer.render(request);
    expect(system).not.toMatch(/\{\{|DIFF/);
    expect(system.endsWith(prompts.constraints.content)).toBe(true);
    expect(`${system}\n=== task ===\n${task}`).toMatchSnapshot();
  });

  it('describe every answer that the schemas allow', () => {
    const text = (role: AgentRole) => prompts[role].content;
    for (const role of ['initialReview', 'followUp', 'finalVerification'] as const) {
      for (const verdict of ['READY_TO_MERGE', 'CHANGES_REQUIRED', 'NEEDS_INPUT', 'BLOCKED']) {
        expect(text(role)).toContain(verdict);
      }
    }
  });
});
