/** Writes arguments so that a POSIX shell reads back exactly the same ones. */
export function quoteArgs(args: readonly string[]): string {
  return args
    .map((arg) => {
      if (arg.includes('\0')) throw new Error('an argument cannot contain a NUL character');
      return `'${arg.replaceAll("'", `'\\''`)}'`;
    })
    .join(' ');
}
