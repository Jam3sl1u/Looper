import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { HeadAndTail, WholeOrNothing } from '../src/output.js';
import { available, makeCheckWorld, sandbox } from './setup.js';

afterAll(() => sandbox.close());
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

// S14 of the threat model.
describe.skipIf(!available)('a command that does not end', () => {
  // It ignores the polite signal, and so does its child, which would write a file later.
  const STUBBORN = `trap '' TERM; echo started; (trap '' TERM; sleep 2; echo x > late) & sleep 30`;

  it('is stopped at its time limit, with everything it started', async () => {
    const { run, workspace } = makeCheckWorld();
    const start = Date.now();
    const result = await run(STUBBORN, { timeoutMs: 700 });
    expect(Date.now() - start).toBeLessThan(5000);
    expect(result).toMatchObject({ outcome: 'TIMED_OUT', exitCode: null, failureSignature: null });
    expect(result.log?.content).toMatch(/^started\n\n\[stopped after 0.7 s\]/);
    await wait(2200);
    expect(existsSync(join(workspace, 'late'))).toBe(false);
  });

  it('is stopped when the job is', async () => {
    const { run, workspace } = makeCheckWorld();
    const controller = new AbortController();
    const running = run(STUBBORN, {}, controller.signal);
    setTimeout(() => {
      controller.abort(new Error('paused'));
    }, 700);
    await expect(running).rejects.toThrow('paused');
    await wait(2200);
    expect(existsSync(join(workspace, 'late'))).toBe(false);
    await expect(run('touch late', {}, controller.signal)).rejects.toThrow('paused');
    expect(existsSync(join(workspace, 'late'))).toBe(false);
  });
});

describe.skipIf(!available)('a flood of output', () => {
  it('is cut in the middle, and does not fill the memory', async () => {
    const { run, workspace } = makeCheckWorld();
    const before = process.memoryUsage().rss;
    const { log, outcome } = await run(
      `echo first; head -c 200000000 /dev/zero | tr '\\0' 'x' | fold -w 99; echo last; exit 1`,
    );
    expect(outcome).toBe('FAILED');
    expect(log?.truncated).toBe(true);
    expect(log?.content.length).toBeLessThan(3_100_000);
    expect(log?.content.startsWith('first\n')).toBe(true);
    expect(log?.content.endsWith('last\n')).toBe(true);
    expect(process.memoryUsage().rss - before).toBeLessThan(150_000_000);
    expect(readFileSync(join(workspace, 'code'), 'utf8')).toBe('code\n');
  });
});

describe('buffers', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}\n`);

  it('keep whole lines of both ends', () => {
    const buffer = new HeadAndTail(100);
    for (const line of lines(1000)) buffer.add(Buffer.from(line));
    const { head, tail } = buffer.read();
    expect(lines(1000).join('').startsWith(head)).toBe(true);
    expect(
      lines(1000)
        .join('')
        .endsWith(tail ?? '?'),
    ).toBe(true);
    expect(head).toMatch(/^line 0\n[\s\S]*\n$/);
    expect(tail).toMatch(/^line \d+\n[\s\S]*line 999\n$/);
  });
  it('show no cut where nothing is missing', () => {
    const buffer = new HeadAndTail(100);
    const text = 'x'.repeat(199);
    for (const part of [text.slice(0, 60), text.slice(60)]) buffer.add(Buffer.from(part));
    expect(buffer.read()).toEqual({ head: text, tail: null });
  });
  it('leave out one endless line, which may hold half a secret', () => {
    const buffer = new HeadAndTail(100);
    buffer.add(Buffer.from('x'.repeat(1000)));
    expect(buffer.read()).toEqual({ head: '', tail: '' });
  });
  it('give a report only when it is complete', () => {
    const report = new WholeOrNothing(4);
    report.add(Buffer.from('ab'));
    expect(report.read()).toBe('ab');
    report.add(Buffer.from('cde'));
    report.add(Buffer.from('f'));
    expect(report.read()).toBeNull();
  });
});
