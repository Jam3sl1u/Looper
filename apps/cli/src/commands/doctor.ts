import { diagnose, type DoctorReport } from '@reviewloop/runtime';
import type { CommandContext } from '../context.js';

const MARKS = { ok: 'ok     ', warning: 'warning', failed: 'FAILED ' } as const;

export function formatReport({ ok, items }: DoctorReport): string {
  const lines = items.flatMap(({ name, status, message, remedy }) => [
    `${MARKS[status]}  ${name}: ${message}`,
    ...(remedy === null ? [] : [`         -> ${remedy}`]),
  ]);
  const end = ok ? 'Ready.' : 'Not ready. Correct what failed and run this again.';
  return [...lines, '', end, ''].join('\n');
}

export async function doctor(
  { env, home, signal, stdout }: CommandContext,
  { json }: { readonly json: boolean },
): Promise<number> {
  const report = await diagnose({ env, home, signal });
  stdout(json ? `${JSON.stringify(report)}\n` : formatReport(report));
  return report.ok ? 0 : 7;
}
