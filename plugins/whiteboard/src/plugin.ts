import { contribute, contributeEach } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { migrate } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import {
  defaultMaxSceneBytes,
  whiteboardCreate,
  whiteboardDraw,
  whiteboardExport,
  whiteboardList,
  whiteboardOperations,
  whiteboardRead,
  whiteboardRemove,
  whiteboardRestore,
  whiteboardUpdate,
} from './contracts.ts'
import { renderPng, renderSvg } from './export.ts'
import { makeBoards, migrations } from './store.ts'
import { boardsPanel } from './ui-metadata.ts'

/** The plugin configuration (`plugins.builtin.whiteboard.config`). */
export const WhiteboardOptions = Schema.Struct({
  maxSceneBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 64 * 1024, maximum: 64 * 1024 * 1024 }))).annotate({
    description: 'Largest serialized scene (elements, images, background) one board stores, in bytes. Default 921 600 (900 KiB).',
  }),
})
export type WhiteboardOptions = typeof WhiteboardOptions.Type

/**
 * Excalidraw whiteboards over SQLite, ported from `@dshfiles/whiteboard` (MIT). Setup needs the `SqlClient` the entry
 * point provides; every verb is an operation, so agents, the CLI, MCP and the web panel call the same behavior.
 */
export const whiteboardPlugin = (options: WhiteboardOptions = {}) =>
  definePlugin({
    id: 'whiteboard',
    version: '0.1.0',
    operations: [...whiteboardOperations],
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(WhiteboardOptions)(options)
      yield* migrate({ plugin: 'whiteboard', migrations: migrations })
      const boards = yield* makeBoards({ maxSceneBytes: settings.maxSceneBytes ?? defaultMaxSceneBytes })

      const impl = { name: 'sqlite', strength: 'default' } as const
      return [
        contribute(whiteboardList).impl({ ...impl, run: boards.list }),
        contribute(whiteboardRead).impl({ ...impl, run: boards.read }),
        contribute(whiteboardCreate).impl({ ...impl, run: boards.create }),
        contribute(whiteboardUpdate).impl({ ...impl, run: boards.update }),
        contribute(whiteboardDraw).impl({ ...impl, run: boards.draw }),
        contribute(whiteboardRemove).impl({ ...impl, run: boards.remove }),
        contribute(whiteboardRestore).impl({ ...impl, run: boards.restore }),
        contribute(whiteboardExport).impl({
          ...impl,
          run: input =>
            Effect.gen(function* () {
              const { scene } = yield* boards.read(input)
              const rendered = renderSvg(scene)
              if (input.format === 'svg')
                return { format: 'svg' as const, mimeType: 'image/svg+xml' as const, data: rendered.svg, width: rendered.width, height: rendered.height }
              const png = yield* renderPng({ svg: rendered.svg, scale: input.scale ?? 2 })

              return { format: 'png' as const, mimeType: 'image/png' as const, ...png }
            }),
        }),
        // Its panel: selected by id, not through `@notrecode/docklayout/contracts`, so a kernel without the layout plugin
        // keeps this entry and the plugin never depends on the layout package.
        contributeEach({
          select: operation => operation.id === 'ui.contributions',
          build: () => ({
            phase: 'finalize',
            name: 'ui-whiteboard',
            map: (entries: ReadonlyArray<unknown>, input: { readonly slot?: string | undefined }) =>
              Effect.succeed(input.slot === undefined ? [...entries, boardsPanel] : entries),
          }),
        }),
      ]
    }),
  })
