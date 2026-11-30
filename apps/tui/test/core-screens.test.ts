import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * The screen files `apps/tui` may still hold, and why. Every other screen is a plugin's `tui` contribution: it is
 * declared in the plugin manifest (so the palette and its `/slash` name never load the screen's module) and the module
 * lives in the plugin's package (`@maocode/budgets/tui/budgets`, loaded on first open). A new hand-written screen
 * bypasses that API and ships in the TUI core, so adding one without a row here fails until the author moves it to the
 * owning plugin — or records why the shell itself must keep it.
 */
const coreScreens = {
  'accounts.ts': 'moves to plugins/ai-accounts (plugin-first-cli TUI batch)',
  'checkpoints.ts': 'moves to plugins/checkpoints (plugin-first-cli TUI batch)',
  'elsewhere.ts': 'moves to plugins/runs with the other shell screens (`runs.elsewhere` is its only read); until then it ships beside team.ts',
  'health.ts': 'moves to plugins/observability (plugin-first-cli TUI batch)',
  'index.ts': 'keep: the screen registry, core screens plus every plugin’s declared one',
  'plugins.ts': 'keep: plugin management is core, symmetric with `mao plugins *`',
  'portals.ts': 'moves to plugins/portals (plugin-first-cli TUI batch)',
  'processes.ts': 'moves to plugins/processes (plugin-first-cli TUI batch)',
  'setup.ts': 'keep: the harness’s own first-run checklist (`onboarding.status`), symmetric with `mao setup`',
  'spec.ts': 'keep: re-exports the `@maocode/cli-plugin/tui` contract that core and plugin screens implement',
  'team.ts': 'moves to plugins/team (plugin-first-cli TUI batch)',
  'usage.ts': 'moves to plugins/observability (plugin-first-cli TUI batch)',
  'workspaces.ts': 'moves to plugins/workspace-jj (plugin-first-cli TUI batch)',
} satisfies Record<string, string>

describe('core TUI screens', () => {
  it.effect('are exactly the allowlisted shell screens, each with its reason', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = path.resolve(import.meta.dirname, '..', 'src', 'app', 'screens')
      const files = (yield* fs.readDirectory(directory)).filter(file => file.endsWith('.ts')).sort()
      assert.deepStrictEqual(
        files,
        Object.keys(coreScreens).sort(),
        'A new screen in apps/tui/src/app/screens must move to the owning plugin: declare it in that plugin’s `maocode.tui` manifest and default-export a ScreenSpec from `./tui/*`, so the palette lists it without loading it. Only the shell screens stay here, each with its reason in apps/tui/test/core-screens.test.ts.',
      )
      for (const [file, reason] of Object.entries(coreScreens)) assert.isAbove(reason.trim().length, 0, `${file} needs a reason`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
