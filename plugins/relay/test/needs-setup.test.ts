import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type Notice, Notices } from '@notrecode/kernel/notices'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Logger, Path, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from '../src/channel.ts'
import { relayServe } from '../src/contracts.ts'
import { relayPlugin } from '../src/plugin.ts'

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

describe('the relay turned on with no relay URL', () => {
  // The owner's `notre serve` printed `WARN … the relay connection stopped … OperationFailed` and a stack trace at every
  // boot: relay enabled, `url` never set. That is a plugin waiting for setup, not a connection that failed.
  it.live('is a needs-setup state: relay.serve ends quietly and raises one notice naming the setting to set', () =>
    Effect.gen(function* () {
      const notices: Array<Notice> = []
      const records: Array<string> = []
      const logger = Logger.make(options => {
        records.push(`${options.logLevel}: ${String(options.message)}`)
      })
      const kernel = yield* makeKernel([relayPlugin({})])
      const events = yield* kernel
        .stream(relayServe, {})
        .pipe(
          Stream.runCollect,
          Effect.provideService(Notices, { raise: notice => Effect.sync(() => void notices.push(notice)) }),
          Effect.provideService(Logger.CurrentLoggers, new Set([logger])),
        )
      assert.deepStrictEqual(events, [], 'no connection attempt')
      assert.deepStrictEqual(records, [], 'no log record')
      assert.strictEqual(notices.length, 1)
      const line = notices[0]?.line ?? ''
      assert.notInclude(line, '\n')
      assert.include(line, 'notre config set relay.url wss://')
    }).pipe(Effect.scoped, Effect.provide(environment)),
  )
})
