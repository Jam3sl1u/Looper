import { openRuntime, type Runtime } from '@reviewloop/runtime';
import type { CommandContext } from './context.js';

export async function withRuntime(
  { env, home, providers, notify, wrap }: CommandContext,
  use: (runtime: Runtime) => Promise<number>,
): Promise<number> {
  const runtime = openRuntime({
    env,
    home,
    ...(providers && { providers }),
    ...(notify && { notify }),
    ...(wrap && { wrap }),
  });
  try {
    return await use(runtime);
  } finally {
    await runtime.close();
  }
}
