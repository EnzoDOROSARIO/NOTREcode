import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { makeKernel } from '@maocode/kernel'
import { makeServerClientsPlugin } from '@maocode/server-clients'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, Layer } from 'effect'

/**
 * The `server-clients` web surface the plugin contributes: the status-bar chip (`statusbar.items`) and the Clients
 * panel, both Effect UI modules (drawn against the real plugin in `clients-ui.test.ts`).
 */

const database = Layer.mergeAll(node({ filename: ':memory:' }), NodeServices.layer)

describe('server clients web surface', () => {
  it.live('contributes the chip to statusbar.items and a Clients panel kind that can repeat', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin(), makeServerClientsPlugin()])
      const entries = yield* kernel.invoke(uiContributions, {})
      const summary = entries.map(entry =>
        entry._tag === 'SlotItem'
          ? { _tag: entry._tag, plugin: entry.plugin, slot: entry.slot, id: entry.id }
          : { _tag: entry._tag, plugin: entry.plugin, id: entry.id, title: entry.title, multiple: entry.multiple },
      )
      assert.deepInclude(summary, { _tag: 'SlotItem', plugin: 'server-clients', slot: 'statusbar.items', id: 'server-clients.remote' })
      assert.deepInclude(summary, { _tag: 'PanelKind', plugin: 'server-clients', id: 'server-clients.clients', title: 'Clients', multiple: true })
      for (const entry of entries) assert.deepNestedInclude(entry, { 'source.version': 2 }, `${entry.id} asks for the Effect UI body`)
    }).pipe(Effect.provide(database)),
  )
})
