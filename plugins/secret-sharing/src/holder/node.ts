import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { Effect, Layer } from 'effect'
import { RpcClient, RpcSerialization } from 'effect/rpc'
import { HolderCalls } from './protocol.ts'
import { KeyRequestRefused } from './shapes.ts'

/** The holder's calls over its socket. One connection per use: a holder that restarts is found again by the next call. */
export const connectHolder = (socket: string) =>
  // Built in the caller's scope: provided to `make` alone, the connection would close before the first call.
  Layer.build(RpcClient.layerProtocolSocket().pipe(Layer.provide([NodeSocket.layerNet({ path: socket }), RpcSerialization.layerNdjson]))).pipe(
    Effect.flatMap(connection => Effect.provide(RpcClient.make(HolderCalls), connection)),
    Effect.mapError(
      () =>
        new KeyRequestRefused({
          reason: 'holder-missing',
          message: 'the key holder does not answer on its socket',
          hint: 'Ask the person who runs this machine to start the key holder.',
        }),
    ),
  )
