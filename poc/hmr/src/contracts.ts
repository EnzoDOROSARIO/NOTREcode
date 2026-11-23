import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema, Stream } from 'effect'

export const greet = defineOperation({
  id: 'demo.greet',
  kind: 'query',
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.String,
})

export const ticker = defineOperation({
  id: 'demo.ticker',
  kind: 'subscription',
  input: Schema.Struct({}),
  output: Schema.String,
  onGenerationChange: 'restart',
})

/** Stable base: contracts and defaults never reload, so operation identity survives every generation. */
export const basePlugin = definePlugin({
  id: 'base',
  version: '1.0.0',
  operations: [greet, ticker],
  setup: Effect.succeed([
    contribute(greet).impl({ name: 'default', strength: 'default', run: input => Effect.succeed(`hello ${input.name}`) }),
    contribute(ticker).impl({ name: 'default', strength: 'default', run: () => Stream.make('tick') }),
  ]),
})
