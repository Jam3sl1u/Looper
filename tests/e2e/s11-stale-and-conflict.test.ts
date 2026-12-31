import { describe, expect, it } from 'vitest';
import { createHarness, expectReady, type Harness } from '../support/engine/harness.js';

const FIXED = { 'src/app.ts': 'ok' };
const typesOf = (h: Harness) =>
  h.storage.events.listAfter({ seq: 0, jobId: h.jobId, limit: 999 }).map((e) => e.type);

/** A finished job, whose source branch was at `source` and base at `base`. */
async function ready() {
  const h = createHarness({ files: { 'src/app.ts': 'BUG leak' } });
  await h.run();
  expectReady(h);
  return h;
}
const later = (h: Harness) => {
  h.world.clock.advance(61_000);
  return h.run();
};

// Apply conflicts are part of apply, in Phase 6.
describe('S11: a branch that moves', () => {
  it.each(['feature', 'main'])('makes a finished result stale: %s', async (ref) => {
    const h = await ready();
    h.workspace.commitRef(ref, { 'src/app.ts': 'news' });
    expect((await later(h)).state).toBe('STALE');
    await expect(h.engine.accept(h.jobId)).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
  });

  it('makes it stale also when the branch is deleted', async () => {
    const h = await ready();
    h.workspace.deleteRef('feature');
    expect((await later(h)).state).toBe('STALE');
  });

  it('and moves back makes the result valid again', async () => {
    const h = await ready();
    const { source } = await h.workspace.currentRefs({
      rootPath: '/',
      sourceRef: 'feature',
      baseRef: 'main',
    });
    h.workspace.commitRef('feature', { 'src/app.ts': 'news' });
    expect((await later(h)).state).toBe('STALE');
    h.workspace.moveRef('feature', source ?? '');
    await later(h);
    expectReady(h);
  });

  it('to the result itself completes the job, because the user merged it', async () => {
    const h = await ready();
    const { head, tree } = await h.workspace.snapshot(h.job().worktreePath ?? '');
    h.workspace.moveRef('feature', head);
    expect((await later(h)).state).toBe('COMPLETED');
    expect(h.storage.checkpoints.listByJob(h.jobId).at(-1)?.tree).toBe(tree);
  });

  it.each(['initialReview', 'planning', 'implementation', 'followUp'] as const)(
    'during %s never ends in a result that looks ready',
    async (role) => {
      const h: Harness = createHarness({
        files: { 'src/app.ts': 'BUG leak' },
        agents: {
          [role]: async () => {
            h.workspace.commitRef('feature', { 'src/app.ts': 'news' });
            await h.world.clock.pass(61_000);
            return undefined;
          },
        },
      });
      expect((await h.run()).state).toBe('STALE');
      expect(typesOf(h).filter((type) => type === 'REFS_MOVED_MEANWHILE')).toHaveLength(1);
      // The work goes on with what was pinned.
      expect(h.workspace.filesIn(h.job().worktreePath ?? '')).toEqual(FIXED);
    },
  );
});
