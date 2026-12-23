# 0001: Monorepo and toolchain

**Status:** accepted, 2026-12-23

## Decision

pnpm workspaces, Node `^22.13.0 || ^24.0.0`, ESM only, TypeScript **6.0.3** in strict mode with project references, Vitest 5, ESLint 10 with `typescript-eslint` type-aware rules, Prettier, `dependency-cruiser` for import boundaries. Exact versions, committed lockfile.

## Reasons

- TypeScript 7 is current, but `typescript-eslint` 8.77.0 supports `<6.1.0`. Type-aware rules such as `no-floating-promises` matter in an engine full of async process handling.
- ESLint 10 needs Node 22.13 or later; Vitest 5, commander 15 and `sandbox-runtime` need 22.12.

## Alternatives

- **TypeScript 7 with Biome:** faster, but loses type-aware rules. Revisit when `typescript-eslint` supports 7.
- **Nx or Turborepo:** not needed at this size.

## Consequences

Upgrading TypeScript is a tracked follow-up. The JetBrains plugin builds with Gradle, outside pnpm.
