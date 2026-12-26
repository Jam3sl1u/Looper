import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Every file below a directory with its content, mode and time. */
export function photograph(dir: string, prefix = ''): Record<string, string> {
  return Object.assign(
    {},
    ...readdirSync(join(dir, prefix)).map((name) => {
      const path = join(prefix, name);
      const stat = lstatSync(join(dir, path));
      if (stat.isDirectory()) return photograph(dir, path);
      const content = stat.isSymbolicLink()
        ? readlinkSync(join(dir, path))
        : readFileSync(join(dir, path)).toString('base64');
      // Git touches an object that it would write again.
      const time = path.startsWith('.git/objects/') ? '' : stat.mtimeMs;
      return { [path]: `${stat.mode} ${time} ${content}` };
    }),
  ) as Record<string, string>;
}
