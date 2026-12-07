import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { ScreenRegistry } from '../src/app/screens/index.ts'

/**
 * The screen files `apps/tui` may still hold, and why. Every other screen is a plugin's `tui` contribution: it is
 * declared in the plugin manifest (so the palette and its `/slash` name never load the screen's module) and the module
 * lives in the plugin's package (`@maocode/budgets/tui/budgets`, loaded on first open). A new hand-written screen
 * bypasses that API and ships in the TUI core, so adding one without a row here fails until the author moves it to the
 * owning plugin — or records why the shell itself must keep it.
 */
const coreScreens = {
  'elsewhere.ts': 'moves to plugins/runs with the other shell screens (`runs.elsewhere` is its only read); until then it ships beside team.ts',
  'health.ts': 'moves to plugins/observability (plugin-first-cli TUI batch)',
  'index.ts': 'keep: the screen registry, core screens plus every plugin’s declared one',
  'plugins.ts': 'keep: plugin management is core, symmetric with `mao plugins *`',
  'spec.ts': 'keep: re-exports the `@maocode/cli-plugin/tui` contract that core and plugin screens implement',
} satisfies Record<string, string>

/**
 * The screens this batch moved out of core: the plugin that owns them now, and the module it default-exports the spec
 * from. A moved screen is no longer a file here, is not on the registry's core list, and its manifest row, module and
 * spec all agree — the three the surface generator reads to list it without loading it.
 */
const pluginScreens = {
  accounts: { plugin: 'ai-accounts', module: './tui/accounts', file: './src/tui/accounts.ts' },
  checkpoints: { plugin: 'checkpoints', module: './tui/checkpoints', file: './src/tui/checkpoints.ts' },
  portals: { plugin: 'portals', module: './tui/portals', file: './src/tui/portals.ts' },
  processes: { plugin: 'processes', module: './tui/processes', file: './src/tui/processes.ts' },
  setup: { plugin: 'plugin-manager', module: './tui/setup', file: './src/tui/setup.ts' },
  team: { plugin: 'team', module: './tui/team', file: './src/tui/team.ts' },
  usage: { plugin: 'observability', module: './tui/usage', file: './src/tui/usage.ts' },
  workspaces: { plugin: 'workspace-jj', module: './tui/workspaces', file: './src/tui/workspaces.ts' },
} satisfies Record<string, { readonly plugin: string; readonly module: string; readonly file: string }>

const Manifest = Schema.Struct({
  exports: Schema.Record(Schema.String, Schema.String),
  maocode: Schema.Struct({
    tui: Schema.Array(
      Schema.Struct({
        screen: Schema.String,
        title: Schema.String,
        slash: Schema.String,
        module: Schema.String,
        operations: Schema.Array(Schema.String),
      }),
    ),
  }),
})

/** A screen module: the spec it default-exports, which is the part of a `ScreenSpec` the manifest has to agree with. */
const Module = Schema.Struct({
  default: Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    slash: Schema.String,
    load: Schema.Struct({ operation: Schema.String }),
  }),
})

describe('core TUI screens', () => {
  it.effect('are exactly the allowlisted shell screens, each with its reason', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const directory = path.join(root, 'apps', 'tui', 'src', 'app', 'screens')
      const files = (yield* fs.readDirectory(directory)).filter(file => file.endsWith('.ts')).sort()
      assert.deepStrictEqual(
        files,
        Object.keys(coreScreens).sort(),
        'A new screen in apps/tui/src/app/screens must move to the owning plugin: declare it in that plugin’s `maocode.tui` manifest and default-export a ScreenSpec from `./tui/*`, so the palette lists it without loading it. Only the shell screens stay here, each with its reason in apps/tui/test/core-screens.test.ts.',
      )
      for (const [file, reason] of Object.entries(coreScreens)) assert.isAbove(reason.trim().length, 0, `${file} needs a reason`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the screens that moved out are served by the plugin that owns them', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      for (const [screen, declared] of Object.entries(pluginScreens)) {
        assert.notInclude(
          ScreenRegistry.core.map(spec => spec.id),
          screen,
          `${screen} is a plugin screen now: plugins/${declared.plugin} declares /${screen}, so core must not load it`,
        )
        const manifestPath = path.join(root, 'plugins', declared.plugin, 'package.json')
        const manifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest))(yield* fs.readFileString(manifestPath))
        const row = manifest.maocode.tui.find(entry => entry.screen === screen)
        assert.isDefined(row, `plugins/${declared.plugin}/package.json needs a maocode.tui row for the ${screen} screen`)
        if (row === undefined) continue
        assert.strictEqual(row.module, declared.module, `the ${screen} screen is declared as plugins/${declared.plugin}${declared.module.slice(1)}`)
        assert.strictEqual(
          manifest.exports[declared.module],
          declared.file,
          `plugins/${declared.plugin}/package.json must export ${declared.module} from ${declared.file}, so the palette can load it on first open`,
        )
        const url = yield* path.toFileUrl(path.join(root, 'plugins', declared.plugin, declared.file))
        const loaded = yield* Effect.tryPromise({ try: () => import(url.href), catch: cause => new Error(String(cause)) })
        const spec = Schema.decodeUnknownSync(Module)(loaded).default
        assert.strictEqual(spec.id, screen)
        assert.strictEqual(spec.slash, row.slash)
        assert.strictEqual(spec.title, row.title)
        assert.strictEqual(spec.load.operation, row.operations[0], 'the manifest lists the operation the screen loads first')
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('lists a screen declared needsThread only while a thread is open', () => {
    const local = { channel: 'local', tools: [] } as const
    assert.notInclude(
      ScreenRegistry.entries({ ...local, selected: null }).map(entry => entry.id),
      'portals',
      '/portals reads the open thread, so it is not offered before one is open',
    )
    assert.include(
      ScreenRegistry.entries({ ...local, selected: 't1' }).map(entry => entry.id),
      'portals',
    )
    assert.notInclude(
      ScreenRegistry.entries({ channel: 'remote', selected: 't1', tools: [] }).map(entry => entry.id),
      'portals',
      'a server the user chose offers it only while it exposes portals.list',
    )
  })
})
