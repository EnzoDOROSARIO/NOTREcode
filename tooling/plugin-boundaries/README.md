# plugin boundaries

A plugin is a package. Its `exports` map is its contract: everything under `src/` that the map does not publish is
internal, and no other plugin may import it. This check reads every plugin source in the workspace and reports an import
that crosses into another plugin's files instead of the specifier its package publishes.

## What counts

1. `unexported-subpath`: `import { x } from '@maocode/observability/src/usage-store.ts'`, when that package's
   `exports` publishes `@maocode/observability` and `@maocode/observability/contracts` but not that subpath.
2. `relative-into-another-plugin`: `import { x } from '../../observability/src/usage-store.ts'`, a relative path whose
   target lands inside another plugin's directory.

A plugin's own files are its business, `packages/*` libraries are not plugins, and another plugin's published specifier is
the way in. Test files are skipped on purpose: a test drives another plugin's real implementation rather than a mock.

## The list

`allow.json` holds the reviewed crossings kept on purpose, each with the file, the specifier and a reason. An entry
matches that exact pair, so an edited path or specifier stops matching and the crossing fails again.

It is empty: no plugin source reaches into another plugin's internals today. The crossings that exist are test files
(`plugins/web-app/test/guests.test.ts` imports `../../members/src/plugin.ts`, and its neighbours), which the check skips
by design.

## Running it

The check is a unit test (`tooling/plugin-boundaries/test/imports.test.ts`): `pnpm exec vitest run --project unit
tooling/plugin-boundaries/test/imports.test.ts`. It reads and parses about 900 files, so it sets its own budget.
