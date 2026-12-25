import { Codecs } from '@notrecode/kernel/codecs'
import { Option, Schema } from 'effect'

/** A followed subscription, by operation id, and which of its events count when not every one does. */
export interface FollowedWatch {
  readonly id: string
  readonly input?: Schema.Json
  readonly about?: (event: Schema.Json) => boolean
}

/** One operation's watch as `changeSignals` follows it: its input, and which of its events count, in the operation's own types. */
export const watchOf = <I, O>(
  operation: { readonly id: string; readonly input: Schema.Codec<I, unknown>; readonly output: Schema.Codec<O, unknown> },
  options: { readonly input?: I; readonly about?: (event: O) => boolean } = {},
): FollowedWatch => {
  const { input, about } = options
  const read = Schema.decodeUnknownOption(Codecs.json(operation.output))
  return {
    id: operation.id,
    ...(input === undefined ? {} : { input: Schema.encodeSync(Codecs.json(operation.input))(input) }),
    ...(about === undefined ? {} : { about: event => Option.exists(read(event), about) }),
  }
}
