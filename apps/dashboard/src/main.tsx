import { render } from 'preact';
import { App } from './app.js';
import { signIn } from './session.js';

const root = document.getElementById('app');
if (root) {
  // Without a daemon the page says so itself.
  await signIn().catch(() => undefined);
  render(<App />, root);
}
