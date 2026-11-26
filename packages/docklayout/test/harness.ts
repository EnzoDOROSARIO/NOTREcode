import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute, definePlugin } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Path } from 'effect'

/** A fresh SQLite file per test, with the Node platform services the plugin's setup and the tests use. */
export const services = Layer.provideMerge(
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      return node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'layout.db') })
    }),
  ),
  NodeServices.layer,
)

/** The `tools.exposed` base the mcp plugin provides, so `exposeTools` marks load without it. */
export const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})
