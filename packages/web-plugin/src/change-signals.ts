import { encodedOperation } from '@notrecode/transport/client'
import { settled } from '@notrecode/runtime-contracts/settled'
import { Effect, Option, Schema, Stream } from 'effect'
import { KernelClient } from './client.ts'

/** A view reads again once a burst of writes (a reorder, a refresh that records every account) is quiet, and at the latest 2 s after its first. */
const settle = { quiet: '150 millis', atMost: '2 seconds' } as const

interface Followed {
  readonly watch?: ReadonlyArray<string> | undefined
  readonly settings?: ((key: string) => boolean) | undefined
}

const SettingKey = Schema.Struct({ key: Schema.String })
const keyOf = Schema.decodeUnknownOption(SettingKey)

/**
 * Every change a view follows, unsettled, for a view whose read is too heavy for `changeSignals`' limit and that settles
 * them itself: each event of the named `watch` subscriptions (`accounts.watch`, `threads.watch`…) and
 * each written setting whose key `settings` accepts (`config.changes`). A subscription the page cannot reach (its plugin
 * off, the operation not exposed) is left out: the others still signal, and with none the stream never emits.
 */
export const changeEvents = (input: Followed): Stream.Stream<void, never, KernelClient> =>
  Stream.unwrap(
    KernelClient.use(client => {
      const follow = (id: string) => client.stream(encodedOperation(id, 'subscription'), {}).pipe(Stream.catch(() => Stream.empty))
      const accepts = input.settings
      const settings =
        accepts === undefined ? [] : [follow('config.changes').pipe(Stream.filter(change => Option.exists(keyOf(change), decoded => accepts(decoded.key))))]
      const sources = [...(input.watch ?? []).map(follow), ...settings]
      return Effect.succeed(Stream.mergeAll(sources, { concurrency: 'unbounded' }).pipe(Stream.as(undefined)))
    }),
  )

/**
 * When a view must read again: `changeEvents` settled into one signal per burst. A view that draws stored state follows
 * this instead of a timer, so a change saved anywhere (another panel, the CLI, an agent) shows everywhere at once.
 */
export const changeSignals = (input: Followed): Stream.Stream<void, never, KernelClient> => changeEvents(input).pipe(settled(settle))
