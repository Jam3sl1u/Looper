import { readFileSync } from 'node:fs';

const design = readFileSync(new URL('../../../docs/TECHNICAL_DESIGN.md', import.meta.url), 'utf8');

/** Text of the design document between two headings. */
export function section(from: string, to: string): string {
  const start = design.indexOf(`\n${from}`);
  const end = design.indexOf(`\n${to}`, start);
  if (start < 0 || end < 0) throw new Error(`no section from "${from}" to "${to}"`);
  return design.slice(start, end);
}
