import { encodedOperation } from '@notrecode/transport/client'
import { settled } from '@notrecode/runtime-contracts/settled'
import { Effect, Option, Schema, Stream } from 'effect'
import { KernelClient } from './client.ts'
import type { FollowedWatch } from './followed-watch.ts'
import { viewShown } from './panel-shown.ts'
import { WaitingLine } from './waiting-line.ts'

/** A view reads again once a burst of writes (a reorder, a refresh that records every account) is quiet, and at the latest 2 s after its first. */
const settle = { quiet: '150 millis', atMost: '2 seconds' } as const

interface Followed {
  readonly watch?: ReadonlyArray<string | FollowedWatch> | undefined
  readonly settings?: ((key: string) => boolean) | undefined
}

const SettingKey = Schema.Struct({ key: Schema.String })
const keyOf = Schema.decodeUnknownOption(SettingKey)

/** Passes changes on while the view is on screen; those that come while it is not become one, when it is shown again. */
const whenShown = <E, R>(changes: Stream.Stream<unknown, E, R>): Stream.Stream<void, E, R> =>
  Stream.merge(Stream.as(changes, 'changed' as const), viewShown()).pipe(
    Stream.mapAccum(
      () => ({ shown: true, old: false }),
      (state, news) => {
        const shown = news === 'changed' ? state.shown : news
        const old = news === 'changed' || state.old
        return [{ shown, old: old && !shown }, old && shown ? [undefined] : []] as const
      },
    ),
  )

/**
 * Every change a view follows, unsettled, for a view whose read is too heavy for `changeSignals`' limit and that paces
 * them itself: each event of the named `watch` subscriptions (`accounts.watch`, `threads.watch`…) and
 * each written setting whose key `settings` accepts (`config.changes`). A subscription the page cannot reach (its plugin
 * off, the operation not exposed) is left out: the others still signal, and with none the stream only signals a reconnect.
 *
 * A connection that is back after a drop is a change too: most of these subscriptions only say "something changed" and
 * replay nothing, so what changed during the cut would stay unseen. A view off screen hears nothing until it is shown,
 * then one change if there was any. That change comes once the open threads have their messages again, or 2 s later: a
 * server that has just started answers slowly, and the text comes first. The `signal-watches` tree rule keeps views on this feed.
 */
export const changeEvents = (input: Followed): Stream.Stream<void, never, KernelClient> =>
  Stream.unwrap(
    KernelClient.use(client => {
      const follow = (watch: string | FollowedWatch) => {
        const { id, input: asked = {}, about = () => true } = typeof watch === 'string' ? { id: watch } : watch
        return client.stream(encodedOperation(id, 'subscription'), asked).pipe(
          Stream.catch(() => Stream.empty),
          Stream.filter(about),
          Stream.as(undefined),
        )
      }
      const accepts = input.settings
      const settings =
        accepts === undefined ? [] : [follow({ id: 'config.changes', about: change => Option.exists(keyOf(change), decoded => accepts(decoded.key)) })]
      const sources = [...(input.watch ?? []).map(follow), ...settings, WaitingLine.of(client).returns]
      return Effect.succeed(whenShown(Stream.mergeAll(sources, { concurrency: 'unbounded' })))
    }),
  )

/**
 * When a view must read again: `changeEvents` settled into one signal per burst. A view that draws stored state follows
 * this instead of a timer, so a change saved anywhere (another panel, the CLI, an agent) shows everywhere at once.
 */
export const changeSignals = (input: Followed): Stream.Stream<void, never, KernelClient> => changeEvents(input).pipe(settled(settle))
