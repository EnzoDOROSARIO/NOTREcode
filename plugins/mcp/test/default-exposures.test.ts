import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools, toolsList } from '@notrecode/runtime-contracts/exposure'
import { Effect } from 'effect'
import { mcpPlugin } from '../src/index.ts'
import { notesPlugin } from './fixtures/notes.ts'
import { services } from './harness.ts'

/**
 * `mcp.defaultExposures: false` turns the harness catalog off: an installation that set it keeps exactly the entries
 * its plugins published themselves. Since the catalog's rows now live next to the plugin that owns each operation
 * (composition wave 6c), they carry `harnessDefault` and the mcp plugin drops exactly those, wherever they were declared.
 * This pins both halves: a marked row disappears, an unmarked plugin entry stays.
 */
const harnessRowPlugin = definePlugin({
  id: 'harness-row',
  version: '1.0.0',
  operations: [],
  // `notes.secret` exists in the notes fixture and is deliberately not marked by its own plugin: this row is the
  // fixture's stand-in for a catalog row that moved next to its owner.
  setup: Effect.succeed([exposeTools({ name: 'harness-row', defaults: true, entries: [{ _tag: 'Tool', operation: 'notes.secret' }] })]),
})

const listed = (options: { readonly defaultExposures: boolean }) =>
  Effect.gen(function* () {
    const kernel: KernelShape = yield* makeKernel([mcpPlugin({ defaultExposures: options.defaultExposures }), notesPlugin, harnessRowPlugin])
    const tools = yield* kernel.invoke(toolsList, {})

    return tools.tools.map(tool => tool.operation)
  }).pipe(Effect.provide(services()), Effect.scoped)

describe('the harness catalog’s switch', () => {
  it.live('drops exactly the entries marked harnessDefault, and keeps what plugins published themselves', () =>
    Effect.gen(function* () {
      const off = yield* listed({ defaultExposures: false })
      // A catalog row on a loaded operation (`tools.list` is mcp's own) is gone.
      assert.notInclude(off, 'tools.list', 'defaultExposures: false drops the harness catalog row for a loaded operation')
      // A plugin's own entry survives: the notes fixture marks these without the marker.
      assert.includeMembers(off, ['notes.add'], 'what a plugin publishes itself stays when the catalog is off')
      // And a row that moved next to an owner is still a catalog row: it carries the marker, so it is dropped too.
      assert.notInclude(off, 'notes.secret', 'a moved catalog row is still dropped by defaultExposures: false')

      const on = yield* listed({ defaultExposures: true })
      assert.includeMembers(on, ['notes.add', 'notes.secret'], 'the catalog is served by default, moved rows included')
      assert.include(on, 'tools.list', 'the catalog row for a loaded operation is served by default')
    }),
  )
})
