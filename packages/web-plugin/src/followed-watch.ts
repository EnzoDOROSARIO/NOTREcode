import { Codecs } from '@notrecode/kernel/codecs'
import { encodedOperation, type TransportClient } from '@notrecode/transport/client'
import { Option, Schema, Stream } from 'effect'

/** A followed subscription on the page's connection: each event that counts is a change. */
export type FollowedWatch = (client: TransportClient) => Stream.Stream<unknown, unknown>

/** One operation's watch as `changeSignals` follows it: its input, and which of its events count, in the operation's own types. */
export const watchOf = <I, O>(
  operation: { readonly id: string; readonly input: Schema.Codec<I, unknown>; readonly output: Schema.Codec<O, unknown> },
  options: { readonly input?: I; readonly about?: (event: O) => boolean } = {},
): FollowedWatch => {
  const { input, about } = options
  const asked = input === undefined ? {} : Schema.encodeSync(Codecs.json(operation.input))(input)
  const read = Schema.decodeUnknownOption(Codecs.json(operation.output))
  const counts = about === undefined ? () => true : (event: Schema.Json) => Option.exists(read(event), about)
  return client => client.stream(encodedOperation(operation.id, 'subscription'), asked).pipe(Stream.filter(counts))
}
