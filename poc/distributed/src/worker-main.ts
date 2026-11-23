import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { Config, Effect, Layer, Option, Path } from 'effect'
import { Command, Flag } from 'effect/cli'
import { runWorker } from './worker.ts'

// Usage: MAOCODE_ENROLLMENT_TOKEN=… node worker-main.ts --url ws://host:port --id worker-1 [--home dir] [--slots 1]
const join = Command.make(
  'worker-join',
  {
    url: Flag.String('url'),
    id: Flag.String('id'),
    home: Flag.optional(Flag.String('home')),
    slots: Flag.Int('slots').pipe(Flag.withDefault(1)),
    token: Flag.String('token').pipe(Flag.withFallbackConfig(Config.String('MAOCODE_ENROLLMENT_TOKEN'))),
  },
  Effect.fn('worker join')(function* (flags) {
    const path = yield* Path.Path
    const temporaryRoot = yield* Config.String('TMPDIR').pipe(Config.withDefault('/tmp'))
    yield* Effect.scoped(
      runWorker({
        url: flags.url,
        token: flags.token,
        workerId: flags.id,
        homeDirectory: Option.getOrElse(flags.home, () => path.join(temporaryRoot, `maocode-worker-${flags.id}`)),
        slots: flags.slots,
      }),
    )
  }),
)

Command.run(join, { version: '0.0.0' }).pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeSocket.layerWebSocketConstructor)),
  NodeRuntime.runMain,
)
