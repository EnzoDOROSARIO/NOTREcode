import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@notrecode/runtime-contracts/ui'
import { layoutPlugin } from '@notrecode/docklayout/plugin'
import { contribute, definePlugin, makeKernel } from '@notrecode/kernel'
import { toolsExposed } from '@notrecode/mcp/contracts'
import { portalsPlugin } from '@notrecode/portals'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Layer, Path } from 'effect'

/**
 * The status-bar count of a thread's open portals (`portals.status`, `plugins/portals/ui/portals-status.js`): the plugin
 * contributes it to `statusbar.items`; `status-ui.test.ts` draws it.
 */

const owner = { id: 'alice', kind: 'human' } as const

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'portals-ui.db') })
  }),
).pipe(Layer.provideMerge(NodeServices.layer))

/** `tools.exposed` with no entries: the base every plugin's `exposeTools` adds to, as presence's UI test has it. */
const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

describe('the portals status item', () => {
  it.live('is contributed to statusbar.items by the plugin, as an Effect UI module', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, layoutPlugin(), portalsPlugin({ owner, gateway: false })])
      const entries = yield* kernel.invoke(uiContributions, {})
      assert.deepInclude(
        entries.map(entry => ({ id: entry.id, plugin: entry.plugin, slot: entry._tag === 'SlotItem' ? entry.slot : undefined })),
        { id: 'portals.status', plugin: 'portals', slot: 'statusbar.items' },
      )
      assert.deepNestedInclude(
        entries.find(entry => entry.id === 'portals.status'),
        { 'source._tag': 'Module' },
        'it is an Effect UI module (drawn in status-ui.test.ts)',
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
