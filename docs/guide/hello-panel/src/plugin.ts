import { contributeUi } from '@maocode/docklayout/contracts'
import { serveUiFolder } from '@maocode/docklayout/serve-ui'
import { definePlugin } from '@maocode/kernel'
import { Effect, Path } from 'effect'

/**
 * A plugin that adds UI and nothing else: a `scratchpad.note` panel kind (open it from any group's menu, as many
 * times as you like, each with its own text) and a `statusbar.items` entry. Both are prebuilt modules in `ui/`,
 * served from this folder by `serveUiFolder`; the web app needs no change to show them. Each body declares the plugin
 * UI API v2, so it draws an Effect UI component and the page mounts it as an island.
 */
export default definePlugin({
  id: 'scratchpad',
  version: '1.0.0',
  setup: Effect.gen(function* () {
    const path = yield* Path.Path
    const root = path.resolve(import.meta.dirname, '..')
    return [
      yield* serveUiFolder({ plugin: 'scratchpad', root }),
      contributeUi({
        plugin: 'scratchpad',
        entries: [
          {
            _tag: 'PanelKind',
            plugin: 'scratchpad',
            id: 'scratchpad.note',
            title: 'Scratchpad',
            icon: 'panel',
            source: { _tag: 'Module', path: 'ui/note.js', version: 2 },
          },
          {
            _tag: 'SlotItem',
            plugin: 'scratchpad',
            slot: 'statusbar.items',
            id: 'scratchpad.status',
            title: 'Scratchpad',
            source: { _tag: 'Module', path: 'ui/status.js', version: 2 },
          },
        ],
      }),
    ]
  }),
})
