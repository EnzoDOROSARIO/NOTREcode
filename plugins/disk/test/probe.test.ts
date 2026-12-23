import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { diskUsage } from '../src/contracts.ts'
import { makeDiskPlugin } from '../src/plugin.ts'

const a = defineOperation({ id: 'workspaces.list', kind: 'query', description: 'test', input: Schema.Struct({}), output: Schema.Json })
const b = defineOperation({ id: 'threads.list', kind: 'query', description: 'test', input: Schema.Struct({}), output: Schema.Json })
const standIns = definePlugin({
  id: 'probe-stand-ins',
  version: '1.0.0',
  operations: [a, b],
  setup: Effect.succeed([
    contribute(a).impl({ name: 'rows', strength: 'default', run: () => Effect.succeed([]) }),
    contribute(b).impl({ name: 'rows', strength: 'default', run: () => Effect.succeed({ threads: [], next: null }) }),
  ]),
})

describe('probe', () => {
  it.effect('invokes by definition', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'disk.db')
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([standIns, makeDiskPlugin({})])
        const generation = yield* kernel.generation
        console.error('DIAG', JSON.stringify(generation.diagnostics))
        const byString = yield* kernel.operation('disk.usage').pipe(Effect.option)
        yield* Effect.log(`BYSTRING ${byString._tag}`)
        const value = yield* kernel.invoke(diskUsage, {})
        yield* Effect.log(`INVOKED ${value.scan.state}`)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
