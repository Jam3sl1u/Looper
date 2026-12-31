import { stripVTControlCharacters } from 'node:util';

/** Failing tests in some output, or null if it is not in this format or not complete. */
type Parser = (output: string) => string[] | null;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The JSON reporters of Vitest and Jest, which have the same shape. */
const jestJson: Parser = (output) => {
  // Package managers print a line or two before it.
  const start = output.search(/^\{/m);
  const end = output.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  let report: Record<string, unknown>;
  try {
    report = record(JSON.parse(output.slice(start, end + 1)));
  } catch {
    return null;
  }
  if (!Array.isArray(report['testResults'])) return null;
  return report['testResults'].flatMap((entry) => {
    const file = record(entry);
    const name = text(file['name']);
    const failed = list(file['assertionResults'])
      .map(record)
      .filter((test) => test['status'] === 'failed')
      .map((test) => `${name} > ${text(test['fullName']) || text(test['title'])}`);
    // A file that cannot even be loaded has no tests.
    return failed.length === 0 && file['status'] === 'failed' ? [name] : failed;
  });
};

const ENTITIES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
};
const attribute = (tag: string, name: string): string => {
  const value = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return (value?.[1] ?? value?.[2] ?? '').replace(
    /&(lt|gt|quot|apos|amp);/g,
    (_, entity: string) => ENTITIES[entity] ?? '',
  );
};

/** Where a tag ends, given that `>` may appear in a value. -1 if it does not end. */
function endOfTag(xml: string, start: number): number {
  let quote = '';
  for (let at = start; at < xml.length; at += 1) {
    const char = xml.charAt(at);
    if (quote !== '') {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return at;
  }
  return -1;
}

const junitXml: Parser = (output) => {
  const failed: string[] = [];
  let current: string | null = null;
  let isOpen = false;
  let at = output.search(/<testsuites?[\s>]/);
  if (at < 0) return null;
  // By hand, and only forward, so that no output makes this slow. Whatever is not well-formed is
  // not trusted.
  for (; at >= 0; at = output.indexOf('<', at)) {
    // Output of a test comes as CDATA and may look like tags.
    const [skip] = ['<![CDATA[', '<!--'].filter((mark) => output.startsWith(mark, at));
    if (skip !== undefined) {
      at = output.indexOf(skip === '<!--' ? '-->' : ']]>', at);
      if (at < 0) return null;
      continue;
    }
    const end = endOfTag(output, at);
    if (end < 0) return null;
    const tag = output.slice(at, end + 1);
    at = end + 1;
    const name = /^<\/?[\w:-]+/.exec(tag)?.[0];
    if (name === '<testcase') {
      const id = [attribute(tag, 'classname'), attribute(tag, 'name')].filter(Boolean).join(' > ');
      current = tag.endsWith('/>') ? null : id;
    } else if (name === '</testcase') current = null;
    else if ((name === '<failure' || name === '<error') && current !== null) {
      failed.push(current);
      current = null;
    } else if (name === '<testsuites' || name === '<testsuite') isOpen = true;
    else if (name === '</testsuites' || name === '</testsuite') isOpen = false;
  }
  return isOpen ? null : failed;
};

/** Test Anything Protocol, as printed by Node, tap, prove and others. */
const tap: Parser = (output) => {
  if (!/^(TAP version \d+|\d+\.\.\d+)/m.test(output)) return null;
  const failed: string[] = [];
  let isDetail = false;
  for (const line of output.split('\n')) {
    // Details of a failure are a block of YAML.
    if (/^\s*---\s*$/.test(line)) isDetail = true;
    if (/^\s*\.\.\.\s*$/.test(line)) isDetail = false;
    const match = isDetail ? null : /^\s*not ok\b[ \d]*(?:- )?(.*)$/.exec(line);
    if (!match) continue;
    const [name = '', directive = ''] = (match[1] ?? '').split(' # ', 2);
    if (!/^(todo|skip)/i.test(directive)) failed.push(name || 'unnamed');
  }
  return failed;
};

const PARSERS = [jestJson, junitXml, tap];
const MAX_TESTS = 500;
const MAX_NAME = 300;

/**
 * Removes what differs from run to run although the test is the same. It removes no more than that:
 * two tests that look the same could hide a new failure behind a known one.
 */
export function normalizeName(name: string, paths: readonly string[]): string {
  let clean = stripVTControlCharacters(name);
  for (const path of paths) clean = clean.replaceAll(path, '');
  return clean
    .replace(/\(\d+(\.\d+)?\s?m?s\)\s*$/, '')
    .replace(/0x[0-9a-f]{6,16}/gi, '0x')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME);
}

/**
 * The failing tests that the output of a failed command names. Null if no format is recognized, or
 * if it names none: then the command failed for a reason that is not known.
 */
export function findFailingTests(output: string, paths: readonly string[]): string[] | null {
  for (const parse of PARSERS) {
    const found = parse(output);
    if (found === null) continue;
    if (found.length === 0 || found.length > MAX_TESTS) return null;
    // Tests with the same name are told apart by their number, so that one more is noticed.
    const seen = new Map<string, number>();
    return found.map((name) => {
      const clean = normalizeName(name, paths);
      const count = (seen.get(clean) ?? 0) + 1;
      seen.set(clean, count);
      return count === 1 ? clean : `${clean} #${count}`;
    });
  }
  return null;
}
