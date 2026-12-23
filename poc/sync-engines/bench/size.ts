/**
 * What each client library adds to a page: one minified ES module per entry, plain and gzipped.
 *
 *   node poc/sync-engines/bench/size.ts
 *
 * Syncular also loads SQLite as WebAssembly, printed on its own line. Its worker entry is what a page would ship.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path } from 'effect'
import { rolldown } from 'rolldown'

const gzipped = (bytes: Uint8Array<ArrayBuffer>) =>
  Effect.promise(async () => (await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).byteLength)

const entries = {
  'ours: @notrecode/transport/client with conditional reads':
    "export { connect } from '@notrecode/transport/client'; export { makeConditionalReads } from '@notrecode/transport/conditional-reads'",
  'effect, which the page already ships': "export { Effect, Schema, Stream } from 'effect'",
  'tanstack-db: createCollection and live queries': "export { createCollection, createLiveQueryCollection } from '@tanstack/db'",
  'syncular: page side': "export { createSyncClientHandle } from '@syncular/client'",
  'syncular: worker side': "import { startSyncWorker } from '@syncular/client/worker/remote'; startSyncWorker()",
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const here = yield* path.fromFileUrl(new URL('.', import.meta.url))
  for (const [name, code] of Object.entries(entries)) {
    const output = yield* Effect.promise(async () => {
      const bundle = await rolldown({
        input: 'virtual:entry',
        platform: 'browser',
        plugins: [
          {
            name: 'entry',
            resolveId: id => (id === 'virtual:entry' ? path.join(here, 'virtual-entry.js') : undefined),
            load: id => (id === path.join(here, 'virtual-entry.js') ? code : undefined),
          },
        ],
      })
      const generated = await bundle.generate({ format: 'es', minify: true })
      await bundle.close()
      return generated.output
    })
    const scripts = output.flatMap(each => (each.type === 'chunk' ? [each.code] : []))
    const bytes = new TextEncoder().encode(scripts.join('\n'))
    yield* Console.log(JSON.stringify({ name, bytes: bytes.byteLength, gzip: yield* gzipped(bytes) }))
  }
  const client = yield* path.fromFileUrl(new URL(import.meta.resolve('@syncular/client')))
  const wasm = path.join(path.dirname(yield* fs.realPath(client)), '../../../@sqlite.org/sqlite-wasm/dist/sqlite3.wasm')
  const bytes = new Uint8Array(yield* fs.readFile(wasm))
  yield* Console.log(JSON.stringify({ name: 'syncular: sqlite3.wasm', bytes: bytes.byteLength, gzip: yield* gzipped(bytes) }))
})

await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)))
