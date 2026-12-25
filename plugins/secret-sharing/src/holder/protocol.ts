import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { KeyAnswer, KeyOverview, KeyRequest, KeyRequestRefused, Text } from './shapes.ts'

/**
 * What a program may ask the key holder over its socket: send one request with a key, read which keys there are and how
 * they were used, and stop all use. There is no call that answers a value and none that adds a key or ends a stop: those
 * are commands of the holder's own OS user (`holder-main.ts`).
 */
export const HolderCalls = RpcGroup.make(
  Rpc.make('request', { payload: { ...KeyRequest.fields, run: Text }, success: KeyAnswer, error: KeyRequestRefused }),
  Rpc.make('overview', {
    payload: { limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })) },
    success: KeyOverview,
    error: KeyRequestRefused,
  }),
  Rpc.make('stop', { success: Schema.Void, error: KeyRequestRefused }),
)
