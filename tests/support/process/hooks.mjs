// Lets a separate Node process run our TypeScript without a build, as the tests do.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, URL } from 'node:url';

const root = new URL('../../../', import.meta.url);

registerHooks({
  resolve(specifier, context, next) {
    const own = /^@reviewloop\/([^/]+)(\/ports|\/node)?$/.exec(specifier);
    if (own) {
      const part = { '/ports': 'ports/index.ts', '/node': 'node.ts' }[own[2]] ?? 'index.ts';
      const file = `${own[1] === 'daemon' ? 'apps' : 'packages'}/${own[1]}/src/${part}`;
      return { url: new URL(file, root).href, format: 'module-typescript', shortCircuit: true };
    }
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL) {
      const url = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
      if (existsSync(fileURLToPath(url)))
        return { url: url.href, format: 'module-typescript', shortCircuit: true };
    }
    return next(specifier, context);
  },
});
