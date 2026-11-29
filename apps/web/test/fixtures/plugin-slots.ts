import { assert } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { contributeUi, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { IslandParams, type IslandModule } from '@maocode/web-plugin'
import { Effect, Layer, Path } from 'effect'
import type { SceneFixtureEntry, SceneReply } from '../../../../tooling/ui-scenes/contracts.ts'
import { SceneKernel } from '../../../../tooling/ui-scenes/kernel.ts'
import { mountIsland } from '../../src/web/effect-ui/island.ts'
import { pluginEffectUi } from '../../src/web/effect-ui/plugin-module.ts'
import { KernelClient } from '../../src/web/kernel-client.ts'

/** One slot item a plugin declares, as its producer declares it: a module in its `ui/` folder, on the v2 API. */
export interface SlotModule {
  readonly slot: string
  readonly id: string
  readonly module: string
}

/**
 * A plugin's real slot modules on the plugin UI API v2, as the page hosts them: served from the plugin's `ui/` folder
 * over a real kernel, loaded through the docklayout registry, and each mounted as the island the page mounts with its
 * slot input as `IslandParams`. Their reads go to a scene (`tooling/ui-scenes`) answering `fixtures`: the module is what
 * is under test, the services behind it have their own tests. The folder is found from the repository root vitest runs
 * in, because this DOM environment's `URL` is not one a file path can be read from.
 */
export const pluginSlots = (options: {
  readonly plugin: string
  /** The plugin's folder, from the repository root: `plugins/agent-loop`. */
  readonly folder: string
  readonly modules: ReadonlyArray<SlotModule>
  readonly fixtures: ReadonlyArray<SceneFixtureEntry>
  /** Answers a call `fixtures` leaves open, so a test sees which writes a body sent and in what order. */
  readonly call?: (operation: string) => SceneReply | undefined
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const producer = definePlugin({
      id: options.plugin,
      version: '0.0.0',
      setup: Effect.succeed([
        contributeUi({
          plugin: options.plugin,
          entries: options.modules.map(entry => ({
            _tag: 'SlotItem' as const,
            plugin: options.plugin,
            slot: entry.slot,
            id: entry.id,
            title: entry.id,
            source: { _tag: 'Module' as const, path: entry.module, version: 2 },
          })),
        }),
      ]),
    })
    const kernel = yield* makeKernel([layoutPlugin({ uiRoots: { [options.plugin]: path.resolve(options.folder) } }), producer])
    const entries = yield* kernel.invoke(uiContributions, {})
    const scene = yield* SceneKernel.make({ scene: `${options.plugin}-slots`, fixtures: options.fixtures, call: options.call })
    const islands = new Map<string, IslandModule>()
    const registry = createRegistry()
    PluginUi.registerContributions({
      registry,
      entries,
      builtins: {},
      invoke: kernel.invoke,
      invokeById: scene.client.invokeById,
      effectUi: { load: pluginEffectUi.load, host: hosting => (islands.set(hosting.id, hosting.island), pluginEffectUi.host(hosting)) },
    })
    /** Loads the slot item as the page does, and mounts the island it answered with on `params`. */
    const mount = (module: SlotModule, params: Readonly<Record<string, string>>) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => registry.load(slotItemKey(module)))
        const island = islands.get(module.id)
        assert.isDefined(island, `${module.id} answered with an Effect UI island`)
        const element = document.createElement('div')
        document.body.append(element)
        yield* Effect.addFinalizer(() => Effect.sync(() => element.remove()))
        if (island === undefined) return element
        yield* mountIsland({
          component: island.component,
          events: island.events,
          props: {},
          element,
          layer: Layer.mergeAll(Layer.succeed(IslandParams, IslandParams.of(params)), Layer.succeed(KernelClient, KernelClient.of(scene.client))),
          onEvent: () => undefined,
        })
        return element
      })
    return { mount }
  })
