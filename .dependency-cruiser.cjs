// The "May import" table in docs/ARCHITECTURE.md. Every package must be listed.
// 'packages/core/ports' means only the port interfaces of core, not the engine.
const PORTS = 'packages/core/ports';
const ADAPTER = ['packages/contracts', PORTS, 'packages/security'];
const CLIENT = ['packages/api-client', 'packages/contracts'];

const MAY_IMPORT = {
  'packages/contracts': [],
  'packages/core': ['packages/contracts'],
  'packages/config': ['packages/contracts'],
  'packages/security': ['packages/contracts'],
  'packages/storage': ['packages/contracts', PORTS],
  'packages/git': ADAPTER,
  'packages/validation': ADAPTER,
  'packages/provider-codex': ADAPTER,
  'packages/provider-claude': ADAPTER,
  'packages/provider-fake': ['packages/contracts', PORTS],
  'packages/notifications': ['packages/contracts', PORTS],
  'packages/runtime': [
    'packages/contracts',
    'packages/core',
    'packages/config',
    'packages/storage',
    'packages/security',
    'packages/git',
    'packages/validation',
    'packages/provider-codex',
    'packages/provider-claude',
    'packages/provider-fake',
    'packages/notifications',
  ],
  'packages/api-client': ['packages/contracts'],
  'apps/daemon': ['packages/runtime', 'packages/contracts'],
  // It also starts the daemon and runs `doctor`, which must work without one.
  'apps/cli': [...CLIENT, 'packages/runtime', 'apps/daemon'],
  'apps/vscode-extension': CLIENT,
  'apps/dashboard': CLIENT,
};

const RESTRICTED_MODULES = {
  'better-sqlite3': 'packages/storage',
  '@anthropic-ai/sandbox-runtime': 'packages/security',
  '@openai/codex-sdk': 'packages/provider-codex',
  '@anthropic-ai/claude-agent-sdk': 'packages/provider-claude',
};

const target = (name) => (name === PORTS ? 'packages/core/(src|dist)/ports[/.]' : `${name}/`);

const packageRules = Object.entries(MAY_IMPORT).map(([name, allowed]) => ({
  name: `may-import:${name}`,
  severity: 'error',
  from: { path: `^${name}/` },
  to: { path: `^(?!${[name, ...allowed].map(target).join('|')})(packages|apps)/` },
}));

const moduleRules = Object.entries(RESTRICTED_MODULES).map(([name, owner]) => ({
  name: `restricted-module:${name}`,
  severity: 'error',
  from: { pathNot: `^${owner}/` },
  to: { path: `(^|/)${name.replace('/', '[/+]')}([@/]|$)` },
}));

module.exports = {
  forbidden: [
    ...packageRules,
    ...moduleRules,
    {
      name: 'unlisted-package',
      severity: 'error',
      from: { path: `^(?!(${Object.keys(MAY_IMPORT).join('|')})/)(packages|apps)/` },
      to: {},
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'no-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true, pathNot: '^vscode$' },
    },
    {
      name: 'source-must-not-import-tests',
      severity: 'error',
      from: { path: '^(packages|apps)/[^/]+/src/' },
      to: { path: '^tests/|^(packages|apps)/[^/]+/test/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules|/dist/' },
    exclude: { path: '/dist/.*\\.map$' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'default'],
    },
  },
};
