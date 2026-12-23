import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Document } from 'yaml';
import type { z } from 'zod';
import { ConfigError, type ConfigIssue } from './error.js';

export const MAX_CONFIG_BYTES = 64 * 1024;

type Path = readonly PropertyKey[];

/** Position of the setting at `path`, or of the closest parent that exists. */
function offsetOf(document: Document, path: Path): number | null {
  let node: unknown = document.contents;
  let offset: number | null = null;
  for (const step of path) {
    if (isMap(node)) {
      const pair = node.items.find((p) => isScalar(p.key) && p.key.value === step);
      if (!pair) break;
      if (isScalar(pair.key)) offset = pair.key.range?.[0] ?? offset;
      node = pair.value;
    } else if (isSeq(node)) {
      node = node.items[Number(step)];
    } else break;
  }
  return offset;
}

function toIssues(
  error: z.ZodError,
  source: string,
  lineOf: (path: Path) => number | null,
): ConfigIssue[] {
  return error.issues.flatMap((issue) => {
    // One issue per unknown key. Escaped, because the key may come from an untrusted file.
    const at =
      issue.code === 'unrecognized_keys'
        ? issue.keys.map((key) => ({ path: [...issue.path, key], message: 'is not allowed here' }))
        : [{ path: issue.path, message: issue.message }];
    return at.map(({ path, message }) => ({
      source,
      path: JSON.stringify(path.map(String).join('.').slice(0, 200)).slice(1, -1),
      line: lineOf(path),
      message,
    }));
  });
}

/** Validates a value that did not come from a file. */
export function parseValue<T>(schema: z.ZodType<T>, value: unknown, source: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ConfigError(
    'INVALID_CONFIG',
    toIssues(result.error, source, () => null),
  );
}

/** Parses and validates one YAML file. */
export function parseFile<T>(schema: z.ZodType<T>, text: string, source: string): T {
  const fail = (code: 'INVALID_YAML' | 'FILE_TOO_LARGE', message: string, line: number | null) =>
    new ConfigError(code, [{ source, path: '', line, message }]);

  if (Buffer.byteLength(text) > MAX_CONFIG_BYTES) {
    throw fail('FILE_TOO_LARGE', `is larger than ${MAX_CONFIG_BYTES / 1024} KiB`, null);
  }
  const lines = new LineCounter();
  const document = parseDocument(text, { lineCounter: lines, prettyErrors: false });
  const [problem] = [...document.errors, ...document.warnings];
  if (problem) {
    // Only the code: the library's message can quote the file.
    throw fail(
      'INVALID_YAML',
      `invalid YAML (${problem.code})`,
      lines.linePos(problem.pos[0]).line,
    );
  }
  let value: unknown;
  try {
    value = document.toJS({ maxAliasCount: 0 });
  } catch {
    throw fail('INVALID_YAML', 'invalid YAML (aliases are not allowed)', null);
  }
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ConfigError(
    'INVALID_CONFIG',
    toIssues(result.error, source, (path) => {
      const offset = offsetOf(document, path);
      return offset === null ? null : lines.linePos(offset).line;
    }),
  );
}
