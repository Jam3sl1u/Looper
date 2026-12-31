import { readConnection } from '@reviewloop/api-client/node';
import { connect } from '../connect.js';
import type { CommandContext } from '../context.js';

/** Opens the dashboard in the browser. */
export async function dashboard(context: CommandContext, open: boolean): Promise<number> {
  const { stdout, system } = context;
  const { code } = await (await connect(context)).dashboardCode();
  const port = readConnection(context)?.port ?? 0;
  // A browser does not send what comes after the #.
  const address = `http://127.0.0.1:${port}/#code=${code}`;
  if (open) {
    try {
      await system(process.platform === 'darwin' ? 'open' : 'xdg-open', [address]);
      stdout('The dashboard is open in your browser.\n');
      return 0;
    } catch {
      // There may be no browser here.
    }
  }
  stdout(`Open this address within a minute. It works once.\n${address}\n`);
  return 0;
}
