import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { type UiContribution, uiContributions, uiModule } from '@maocode/docklayout/contracts'
import { PluginUi } from '@maocode/docklayout/sources'
import { Kernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { Effect, Layer, Option } from 'effect'
import { local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ MAOCODE_HOME: options.home })))))

/** The section asks for the Effect UI body; this file drives the v1 body the module still answers on an older page. */
const asRolledBack = (entry: UiContribution): UiContribution =>
  entry.source._tag === 'Module' ? { ...entry, source: { _tag: 'Module', path: entry.source.path } } : entry

/**
 * The leftovers built-in's channels: the exposure the mcp seam gets, the Settings section the layout serves, and the
 * section's page module calling `leftovers.list`. The plugin package holds the operation and its UI folder; the wiring
 * lives in the runtime because `@maocode/leftovers` is depended on by the runs plugin.
 */
describe('the leftovers built-in', () => {
  it.live(
    'exposes the preview and the removal, serves its Settings section, and the section loads the preview',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel

            // Every channel gets the preview from one declaration: the agent tool, MCP, `mao` and the palette.
            const exposed = yield* kernel.invoke(toolsExposed, {})
            const entry = (operation: string) => exposed.find(candidate => candidate._tag !== 'Resource' && candidate.operation === operation)
            assert.deepInclude(entry('leftovers.list'), { _tag: 'Tool', title: 'Leftovers', cli: { path: ['leftovers'] } })
            assert.include(JSON.stringify(entry('leftovers.list')), '"each":"items"')
            assert.deepInclude(entry('leftovers.remove'), { _tag: 'Tool', destructive: true, title: 'Remove leftovers' })
            assert.deepInclude(entry('leftovers.scan'), { _tag: 'Internal' })
            assert.deepInclude(entry('leftovers.reap'), { _tag: 'Internal' })

            const sections = yield* kernel.invoke(uiContributions, { slot: 'settings.sections' })
            assert.deepInclude(sections, {
              _tag: 'SlotItem',
              plugin: 'leftovers',
              slot: 'settings.sections',
              id: 'leftovers.settings',
              title: 'Leftovers',
              icon: 'trash',
              source: { _tag: 'Module', path: 'ui/leftovers.js', version: 2 },
            })

            // The page module is served from the plugin's own folder, over `ui.module` like any other plugin UI file.
            const page = yield* kernel.invoke(uiModule, { plugin: 'leftovers', path: 'ui/leftovers.js' })
            assert.strictEqual(page.contentType, 'text/javascript')
            assert.include(page.source, 'export default')

            const registry = createRegistry()
            PluginUi.registerContributions({
              registry,
              entries: sections.filter(entry => entry.id === 'leftovers.settings').map(asRolledBack),
              builtins: {},
              invoke: (operation, input) => kernel.invoke(operation, input),
            })
            const body = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'settings.sections', id: 'leftovers.settings' })))
            const started = Option.getOrThrow(body?.init({}) ?? Option.none())
            const [loaded] = yield* Effect.forEach(started.commands, command => command.effect)
            assert.deepInclude(loaded, { _tag: 'Loaded' })
            // The ownership ledger and the runs and artifacts built-ins are on by default: their kinds answer `ok` (the
            // ledger has no record of this run), the others `unavailable`.
            const report = JSON.parse(JSON.stringify(loaded))
            assert.lengthOf(report.report.kinds, 6)
            assert.deepStrictEqual(
              report.report.kinds.map((kind: { readonly kind: string }) => kind.kind),
              ['process', 'workspace', 'jj-workspace', 'run', 'artifact', 'owned'],
            )
          }),
        })
      }).pipe(Effect.provide(platform)),
    // It boots the runtime (its plugins, storage and migrations) rather than calling the plugin alone.
    15_000,
  )
})
