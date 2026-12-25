import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { Effect, Option, Schema } from 'effect'

export const configSet = defineOperation({
  id: 'config.set',
  kind: 'mutation',
  description: 'Keeps a setting of one thread.',
  input: Schema.Struct({ key: Schema.String, value: Schema.Json, scope: Schema.String, thread: Schema.String }),
  output: Schema.Null,
})

const configUnset = defineOperation({
  id: 'config.unset',
  kind: 'mutation',
  description: 'Forgets a setting of one thread.',
  input: Schema.Struct({ key: Schema.String, scope: Schema.String, thread: Schema.String }),
  output: Schema.Null,
})

/** The settings of each thread, kept in memory: what the config plugin does for `agent-loop.modelRoute`. */
export const threadSettings = () => {
  const kept = new Map<string, Schema.Json>()
  return definePlugin({
    id: 'fixture-thread-settings',
    version: '1.0.0',
    operations: [configResolve, configSet, configUnset],
    setup: Effect.succeed([
      contribute(configSet).impl({
        name: 'memory',
        run: input =>
          Effect.sync(() => {
            kept.set(`${input.thread} ${input.key}`, input.value)
            return null
          }),
      }),
      contribute(configUnset).impl({
        name: 'memory',
        run: input =>
          Effect.sync(() => {
            kept.delete(`${input.thread} ${input.key}`)
            return null
          }),
      }),
      contribute(configResolve).impl({
        name: 'thread-settings',
        overrides: ['runtime/live'],
        run: (input, previous) => {
          const value = kept.get(`${input.threadId ?? ''} ${input.key}`)
          if (value !== undefined) return Effect.succeed({ key: input.key, value, source: 'thread' as const, apply: 'live' as const, threadScoped: true })
          return Option.match(previous, {
            onNone: () => Effect.succeed({ key: input.key, value: null, source: 'default' as const, apply: 'live' as const, threadScoped: false }),
            onSome: next => next(input),
          })
        },
      }),
    ]),
  })
}
