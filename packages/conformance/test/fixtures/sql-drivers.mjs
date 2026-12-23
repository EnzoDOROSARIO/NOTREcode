/**
 * The storage contract's cases on the Bun SQLite driver, printed as an `AdapterReport` for the system test to compare
 * with the Node driver's observations. `bun:sqlite` exists only inside Bun, so this is a program (`bun <this file>`),
 * never a module the test process imports: the JSON on stdout is the payload (`AdapterReport`).
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { AdapterReport, sqlStorageConformance } from '@notrecode/conformance/adapters'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Console, Context, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * A database file of its own per case: the cases assume a fresh instance, and the report says nothing about which file
 * an observation came from.
 */
const freshDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const client = SqlitePlatform.bun({ filename: path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'conformance-bun-' }), 'db.sqlite') })
  return yield* Effect.map(Layer.build(client), context => Context.get(context, SqlClient.SqlClient))
})

const program = Effect.gen(function* () {
  const report = yield* sqlStorageConformance({ implementations: [{ name: 'bun', make: freshDatabase }] })
  yield* Console.log(Schema.encodeSync(Schema.fromJsonString(AdapterReport))(report))
})

// A failing program (an uncaught defect, or Bun refusing `bun:sqlite`) rejects, and Bun exits non-zero with what it said.
await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)))
