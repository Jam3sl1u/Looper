import { answer } from '@reviewloop/provider-fake';
import axe from 'axe-core';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { question, reviewOf } from '../support/engine/agents.js';
import { canRunChecks, makeSlice } from '../support/slice.js';

type Slice = ReturnType<typeof makeSlice>;
type Options = Parameters<typeof makeSlice>[0];
const files = { 'src/app.ts': 'one\nBUG leak\n' };

const hasBrowser = existsSync(chromium.executablePath()) || process.env['CI'] !== undefined;
const hasPages =
  existsSync(new URL('../../apps/dashboard/out/app.js', import.meta.url)) ||
  process.env['CI'] !== undefined;
let browser: Browser;

/** The page as `reviewloop dashboard` opens it. */
async function open(slice: Slice, proxy?: string) {
  await slice.launch();
  let address = '';
  const system = (_: string, [first = '']: readonly string[]) => {
    address = first;
    return Promise.resolve();
  };
  expect((await slice.run(['dashboard'], { system })).code).toBe(0);
  const context = await browser.newContext(
    // Without the bypass, a browser goes to its own machine directly.
    proxy === undefined ? {} : { proxy: { server: proxy, bypass: '<-loopback>' } },
  );
  onTestFinished(() => context.close());
  context.setDefaultTimeout(15_000);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // What it complains about would be blocked, which must never be needed.
    if (message.text().includes('Content Security Policy')) problems.push(message.text());
  });
  await page.goto(address);
  await page
    .getByRole('navigation')
    .getByText(/No reviews yet|feature/)
    .first()
    .waitFor();
  return { page, context, address, problems };
}
/** A proxy between the browser and the daemon that can be cut, also in the middle of an answer. */
async function makeCable() {
  let isCut = false;
  const sockets = new Set<Socket>();
  const server = createServer((from, to) => {
    const { method, headers } = from;
    const onward = request(from.url ?? '', { method, headers }, (answer) => {
      to.writeHead(answer.statusCode ?? 500, answer.headers);
      answer.pipe(to);
    });
    onward.on('error', () => to.destroy());
    to.on('close', () => onward.destroy());
    from.pipe(onward);
  });
  server.on('connection', (socket: Socket) => {
    if (isCut) socket.destroy();
    sockets.add(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => void server.close());
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    cut() {
      isCut = true;
      for (const socket of sockets) socket.destroy();
    },
    connect: () => (isCut = false),
  };
}
const setup = async (options: Options = { files }) => {
  const slice = makeSlice(options);
  return { slice, ...(await open(slice)) };
};
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const seen = (page: Page, text: string) => page.getByRole('main').getByText(text).first().waitFor();
const openJob = (page: Page) => page.getByRole('link', { name: /^feature/ }).click();

async function violations(page: Page) {
  await page.evaluate(axe.source);
  const { violations: found } = await page.evaluate(() =>
    (globalThis as unknown as { axe: typeof axe }).axe.run(),
  );
  return found.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.html).join(' ')}`);
}

describe.skipIf(!canRunChecks || !hasBrowser || !hasPages)('the dashboard', () => {
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser.close());

  it('follows a review live, shows everything about it, and applies it', async () => {
    const { slice, page, problems } = await setup();
    // Started somewhere else, after the page was opened.
    await slice.start();
    await openJob(page);
    await seen(page, 'ready');
    await page.getByText('F1 leak').click();
    await seen(page, 'line 2 says so');
    await page.getByText('Show the changes').click();
    await seen(page, '-BUG leak');
    await seen(page, '+ok');
    await page.getByText('Output').click();
    expect(await page.title()).toBe('(1) ReviewLoop');
    expect(slice.repo.git('show', 'feature:src/app.ts')).toContain('BUG');

    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await seen(page, 'completed');
    expect(slice.repo.git('show', 'feature:src/app.ts')).toBe('one\nok');
    expect(await page.title()).toBe('ReviewLoop');
    expect(problems).toEqual([]);
  });

  it('answers a question with the keyboard, and says what is missing', async () => {
    const { slice, page } = await setup({
      files,
      agents: {
        initialReview: (call) =>
          call.nth === 1
            ? answer(reviewOf(call, { verdict: 'NEEDS_INPUT', questions: [question()] }))
            : undefined,
      },
    });
    const { job } = await slice.start();
    await page.getByRole('link', { name: /has a question/ }).focus();
    await page.keyboard.press('Enter');
    await heading(page, 'How long may a token live?').waitFor();
    await page.locator('main:focus').waitFor();
    await page.getByRole('button', { name: 'Answer' }).press('Enter');
    await page.getByRole('alert').getByText('Choose or write an answer.').waitFor();
    await page.getByRole('radio', { name: /An hour/ }).press('Space');
    await page.getByRole('button', { name: 'Answer' }).press('Enter');
    await seen(page, 'ready');
    expect((await slice.client.get(job.id)).questions).toMatchObject([
      { status: 'ANSWERED', answer: { choiceId: 'short' } },
    ]);
  });

  it('says when the connection is lost, and misses nothing when it is back', async () => {
    const slice = makeSlice({ files });
    const cable = await makeCable();
    const { page } = await open(slice, cable.address);
    cable.cut();
    await page.getByRole('status').getByText('ReviewLoop does not answer').waitFor();
    await slice.start();
    expect(await page.getByRole('link', { name: /^feature/ }).count()).toBe(0);
    cable.connect();
    await page.getByRole('link', { name: /^feature.*ready$/ }).waitFor();
    expect(await page.getByText('ReviewLoop does not answer').isVisible()).toBe(false);
    await slice.stop();
    await page.getByRole('status').getByText('ReviewLoop does not answer').waitFor();
    // What was known is still there.
    await page.getByRole('link', { name: /^feature.*ready$/ }).waitFor();
  });

  it('shows why something did not work', async () => {
    const { slice, page } = await setup();
    await slice.start();
    await openJob(page);
    slice.repo.write({ 'src/app.ts': 'my work' });
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.getByRole('alert').getByText('not committed').waitFor();
    await page.goto(`${new URL(page.url()).origin}/#/jobs/job_unknown`);
    await page.getByRole('alert').waitFor();
  });

  it('shows text of others as text', async () => {
    const title = '<img/src=x/onerror=alert(1)><script>alert(1)</script>[x](javascript:alert(1))';
    const { slice, page, problems } = await setup({ files: { 'src/app.ts': `BUG ${title}\n` } });
    page.on('dialog', () => problems.push('a dialog'));
    await slice.start().catch(() => undefined);
    await openJob(page);
    await seen(page, title);
    await page.getByText('F1').first().click();
    expect(await page.locator('img, #app script, a[href^=javascript]').count()).toBe(0);
    expect(problems).toEqual([]);
  });

  it.each(['light', 'dark'] as const)('has no known accessibility problem, %s', async (theme) => {
    const { slice, page } = await setup();
    await page.emulateMedia({ colorScheme: theme });
    await slice.start();
    expect(await violations(page)).toEqual([]);
    await openJob(page);
    for (const text of ['F1 leak', 'Show the changes', 'Output'])
      await page.getByText(text).click();
    await seen(page, '+ok');
    expect(await violations(page)).toEqual([]);
  });

  it('stays signed in after a reload, but the address works only once', async () => {
    const { page, address, context } = await setup();
    expect(page.url()).toBe(`${new URL(address).origin}/`);
    await page.reload();
    await page.getByText('No reviews yet').waitFor();
    // The same browser with the cookie, but without the second secret.
    const other = await context.newPage();
    await other.goto(address);
    await other.getByText('This page is not signed in').waitFor();
  });
});
