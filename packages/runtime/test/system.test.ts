import { idSchema } from '@reviewloop/contracts';
import { createRedactor } from '@reviewloop/security';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { createLogger } from '../src/logging.js';
import { createIdSource, systemClock } from '../src/system.js';

describe('IDs', () => {
  it('are valid, and always sort after the earlier ones', () => {
    let time = Date.UTC(2026, 0, 1);
    const ids = createIdSource(() => time);
    const made = Array.from({ length: 2000 }, (_, i) => {
      if (i === 500) time += 1;
      if (i === 1000) time -= 60_000; // The clock was set back.
      if (i === 1500) time += 120_000;
      return ids.next('job');
    });
    expect(made.every((id) => idSchema('job').safeParse(id).success)).toBe(true);
    expect([...made].sort()).toEqual(made);
    expect(new Set(made).size).toBe(made.length);
    expect(ids.next('attempt')).toMatch(/^att_/);
  });
  it('carry the time, and differ between two sources', () => {
    const make = () => createIdSource(() => 1469918176385).next('job');
    expect(make()).toMatch(/^job_01ARYZ6S41/);
    expect(make()).not.toBe(make());
  });
});

describe('the clock', () => {
  it('sleeps, and wakes up when told to stop', async () => {
    const start = performance.now();
    await systemClock.sleep(20, new AbortController().signal);
    expect(performance.now() - start).toBeGreaterThanOrEqual(19);
    const controller = new AbortController();
    const long = systemClock.sleep(2 ** 40, controller.signal);
    controller.abort();
    await expect(long).rejects.toThrow();
    await expect(systemClock.sleep(0, controller.signal)).rejects.toThrow();
  });
});

describe('the log', () => {
  const setup = (maxBytes?: number) => {
    const logDir = join(makeTmpDir(), 'logs');
    const redactor = createRedactor({ MY_TOKEN: 'hunter2hunter2' });
    const log = createLogger({ logDir, redactor, now: () => 0, ...(maxBytes && { maxBytes }) });
    return { logDir, log, path: join(logDir, 'reviewloop.log') };
  };

  it('has one JSON object per line, without secrets, and is private', () => {
    const { logDir, log, path } = setup();
    log.info('job.started', { job: 'job_1', note: 'two\nlines "hunter2hunter2"' });
    log.error('job.failed', new TypeError('no hunter2hunter2'), { job: 'job_1' });
    log.error('odd', 'just a text');
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toMatchObject([
      { at: '1970-01-01T00:00:00.000Z', level: 'info', event: 'job.started', job: 'job_1' },
      { level: 'error', name: 'TypeError', message: 'no [redacted:environment]' },
      { level: 'error', name: 'unknown' },
    ]);
    expect(lines.join()).not.toContain('hunter2');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(logDir).mode & 0o777).toBe(0o700);
  });

  it('keeps five files of limited size', () => {
    const { logDir, log } = setup(1000);
    for (let i = 0; i < 200; i += 1) log.info('tick', { i });
    const files = readdirSync(logDir);
    expect(files).toHaveLength(5);
    for (const file of files) expect(statSync(join(logDir, file)).size).toBeLessThanOrEqual(1000);
    expect(readFileSync(join(logDir, 'reviewloop.log'), 'utf8')).toContain('"i":199');
  });

  it('never ends a job because it cannot be written', () => {
    const { logDir, log, path } = setup();
    rmSync(logDir, { recursive: true });
    expect(() => {
      log.info('x');
    }).not.toThrow();
    expect(existsSync(path)).toBe(false);
  });
});
