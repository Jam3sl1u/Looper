import { describe, expect, it } from 'vitest';
import { findFailingTests, normalizeName } from '../src/parsers.js';

const find = (output: string) => findFailingTests(output, ['/work/tree/', '/tmp/x']);

const JEST = JSON.stringify({
  numFailedTests: 1,
  testResults: [
    {
      name: '/work/tree/a.test.ts',
      status: 'failed',
      assertionResults: [
        { status: 'passed', fullName: 'a works', title: 'works' },
        { status: 'failed', fullName: 'a breaks', title: 'breaks' },
        { status: 'failed', title: 'has no full name' },
      ],
    },
    { name: '/work/tree/b.test.ts', status: 'failed', assertionResults: [] },
    { name: '/work/tree/c.test.ts', status: 'passed', assertionResults: [] },
  ],
});
const JUNIT = `> pkg@1.0.0 test
> runner
<?xml version="1.0"?>
<testsuites tests="4">
  <testsuite name="s">
    <testcase classname="s.One" name="works" time="0.1"/>
    <testcase name='breaks &lt;here&gt; > "now"' classname="s.One"><failure message="a > b">
      <![CDATA[ <testcase name="fake"><failure/></testcase> ]]></failure></testcase>
    <!-- <testcase name="old"><error/></testcase> -->
    <testcase name="skipped"><skipped/></testcase>
    <testcase name="crashes"><error type="x"/><failure/></testcase>
  </testsuite>
</testsuites>
`;
const TAP = `TAP version 13
# Subtest: outer
    not ok 1 - inner (12.5ms)
      ---
      error: |-
        not ok 7 - not a test
      ...
    1..1
not ok 1 - outer
ok 2 - fine
not ok 3 - later # TODO not done
not ok 4 no dash
1..4
`;

describe('failing tests are found in', () => {
  it('JSON of Vitest and Jest', () => {
    const names = ['a.test.ts > a breaks', 'a.test.ts > has no full name', 'b.test.ts'];
    expect(find(JEST)).toEqual(names);
    expect(find(`> pkg@1.0.0 test /work/tree\n> jest --json\n\n${JEST}\n\nDone.`)).toEqual(names);
  });
  it('JUnit XML', () => {
    expect(find(JUNIT)).toEqual(['s.One > breaks <here> > "now"', 'crashes']);
  });
  it('TAP', () => {
    expect(find(TAP)).toEqual(['inner', 'outer', 'no dash']);
  });
});

describe('nothing is guessed from', () => {
  it.each([
    ['ordinary output', '1 failed\nnot ok, sorry\n'],
    ['nothing', ''],
    ['JSON of something else', '{"testResults": 3}'],
    ['JSON that was cut', JEST.slice(0, -20)],
    ['XML that was cut', JUNIT.slice(0, JUNIT.indexOf('<error'))],
    ['XML with an open quote', '<testsuite><testcase name="x></testsuite>'],
    ['a report without a failure', '1..1\nok 1 - fine\n'],
    ['too many failures', `1..501\n${'not ok 1 - x\n'.repeat(501)}`],
  ])('%s', (_, output) => {
    expect(find(output)).toBeNull();
  });
});

describe('names', () => {
  it('lose what differs from run to run', () => {
    const color = '\u001b[31m';
    expect(normalizeName(`${color}a\u001b[0m  b /tmp/x/f 0xDEADBEEF (3 ms)`, ['/tmp/x/'])).toBe(
      'a b f 0x',
    );
  });
  it('keep what tells tests apart', () => {
    const names = ['takes 5 s', 'takes 10 s', 'parses :12', 'parses :13', '0x1f', '0x2f'];
    expect(names.map((name) => normalizeName(name, []))).toEqual(names);
    expect(find('1..3\nnot ok 1 - x\nnot ok 2 - x\nnot ok 3 - x\n')).toEqual(['x', 'x #2', 'x #3']);
  });
});

it.each([
  ['quotes', '<testsuite>' + '<error "'.repeat(400_000)],
  ['open tags', '<testsuite>' + '<'.repeat(3_000_000)],
  ['CDATA', '<testsuite>' + '<![CDATA['.repeat(300_000)],
  ['braces', '{\n'.repeat(1_000_000)],
  ['spaces', `1..1\nnot ok${' '.repeat(3_000_000)}\n`],
  ['digits', `1..1\nnot ok ${'1 '.repeat(1_500_000)}#\n`],
])('hostile output stays fast: %s', (_, output) => {
  const start = performance.now();
  find(output);
  expect(performance.now() - start).toBeLessThan(2000);
});
