import type { PanelBadge } from '@maocode/runtime-contracts/ui'
import { PanelBadges } from '@maocode/runtime-contracts/ui'
import { encodedOperation } from '@maocode/transport/client'
import { Duration, Effect, Stream } from 'effect'
import { KernelClient } from '../kernel-client.ts'

/**
 * Each badge's count as it changes (`PanelKind.badge`): the kind's query read once connected, then again on every event
 * of its `watch` subscription, or every 30 s while the page is visible when it names none. Loaded with the first count,
 * not with the page (`panel-badges.ts`).
 */

/** A kind and the badge it declares. */
interface BadgeSource {
  readonly kind: string
  readonly badge: PanelBadge
}

/** How long a burst of events (a watch's first snapshot, one row per item) settles before the count is read again. */
const settle = Duration.millis(150)
const pollEvery = Duration.seconds(30)

const visible = () => globalThis.document?.visibilityState !== 'hidden'

/**
 * One kind's count, as it changes: a failed read (the plugin turned off, the query refused) counts none, so a stale pill
 * never stays; a watch that ends or fails falls back to the 30 s read.
 */
const countsOf = (source: BadgeSource): Stream.Stream<{ readonly kind: string; readonly count: number }, never, KernelClient> =>
  Stream.unwrap(
    KernelClient.use(client => {
      const read = client.invokeById(source.badge.operation, source.badge.input ?? {}).pipe(
        Effect.map(answer => PanelBadges.countOf(answer, source.badge.field)),
        Effect.orElseSucceed(() => 0),
      )
      const poll = Stream.tick(pollEvery).pipe(Stream.filter(visible))
      const watch = source.badge.watch
      const triggers =
        watch === undefined
          ? poll
          : Stream.concat(
              Stream.make(undefined),
              client.stream(encodedOperation(watch, 'subscription'), {}).pipe(
                Stream.debounce(settle),
                Stream.catch(() => poll),
              ),
            )
      return Effect.succeed(
        triggers.pipe(
          Stream.mapEffect(() => read),
          Stream.changes,
          Stream.map(count => ({ kind: source.kind, count })),
        ),
      )
    }),
  )

/** Every badge's count, merged: one stream per kind, so a slow query holds back only its own pill. */
export const badgeCounts = (sources: ReadonlyArray<BadgeSource>) => Stream.mergeAll(sources.map(countsOf), { concurrency: 'unbounded' })
