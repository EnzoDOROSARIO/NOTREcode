import { contributeUi, type UiContribution } from '@maocode/docklayout/contracts'
import { serveUiFolder } from '@maocode/docklayout/serve-ui'
import { definePlugin } from '@maocode/kernel'
import { Effect, Path } from 'effect'

const plugin = 'palette-proof'
const entries: ReadonlyArray<UiContribution> = [
  { _tag: 'PanelKind', plugin, id: 'palette-proof.note', title: 'Scratchpad', source: { _tag: 'Module', path: 'ui/note.js', version: 2 } },
  ...['thread.header.actions', 'statusbar.items'].flatMap(slot =>
    [5, 1, 4, 2, 3].map((rank): UiContribution => ({
      _tag: 'SlotItem',
      plugin,
      slot,
      id: `palette-proof.${rank}`,
      rank: rank - 10,
      source: { _tag: 'Module', path: 'ui/status.js', version: 2 },
    })),
  ),
]

export default definePlugin({
  id: plugin,
  version: '1.0.0',
  setup: Effect.gen(function* () {
    const path = yield* Path.Path
    const root = yield* path.fromFileUrl(new URL('../../../../docs/guide/hello-panel/', import.meta.url))
    return [yield* serveUiFolder({ plugin, root }), contributeUi({ plugin, entries })]
  }),
})
