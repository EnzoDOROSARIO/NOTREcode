import { Codecs } from '@notrecode/kernel/codecs'
import { encodedOperation, type TransportClient } from '@notrecode/transport/client'
import { Option, Schedule, Schema, Stream } from 'effect'

/** A followed subscription on the page's connection: each event that counts is a change. */
export type FollowedWatch = (client: TransportClient) => Stream.Stream<unknown, unknown>

/** A watch that failed (the server refused it or did not answer) is followed again after this wait. */
const retryAfter = Schedule.spaced('30 seconds')

/**
 * One operation's watch as `changeSignals` follows it: its input, and which of its events count, in the operation's own
 * types. `late` joins a stream the page already follows at any moment, for a watch that opens with no event
 * (`StreamOptions.follow`). `replay: 'latest'` joins with the latest snapshot. `retried` follows a failed watch again every 30 s.
 */
export const watchOf = <I, O>(
  operation: { readonly id: string; readonly input: Schema.Codec<I, unknown>; readonly output: Schema.Codec<O, unknown> },
  options: { readonly input?: I; readonly about?: (event: O) => boolean; readonly late?: boolean; readonly replay?: 'latest'; readonly retried?: boolean } = {},
): FollowedWatch => {
  const { input, about, late, retried } = options
  const asked = input === undefined ? {} : Schema.encodeSync(Codecs.json(operation.input))(input)
  const read = Schema.decodeUnknownOption(Codecs.json(operation.output))
  const counts = about === undefined ? () => true : (event: Schema.Json) => Option.exists(read(event), about)
  const follow = late === true ? { follow: { late } } : options.replay === 'latest' ? { replay: options.replay } : {}
  return client => {
    const events = client.stream(encodedOperation(operation.id, 'subscription'), asked, follow)
    return (retried === true ? Stream.retry(events, retryAfter) : events).pipe(Stream.filter(counts))
  }
}
