import { parseArgs, type ParseArgsConfig } from 'node:util';

export class UsageError extends Error {}

export function parse<const T extends NonNullable<ParseArgsConfig['options']>>(
  args: readonly string[],
  options: T,
) {
  try {
    return parseArgs({ args: [...args], allowPositionals: true, options });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : 'wrong arguments');
  }
}

/** Exactly these arguments, by name. */
export function named<const N extends string>(
  command: string,
  positionals: readonly string[],
  names: readonly N[],
): Record<N, string> {
  if (positionals.length !== names.length) {
    const needed = names.map((name) => `<${name}>`).join(' ');
    throw new UsageError(`Use: reviewloop ${command} ${needed}`.trim());
  }
  return Object.fromEntries(names.map((name, i) => [name, positionals[i]])) as Record<N, string>;
}

export function parseCount(flag: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (!/^[1-9]\d{0,3}$/.test(text)) throw new UsageError(`${flag} must be a number from 1.`);
  return Number(text);
}
