import { Clock, Effect, PubSub, Stream } from 'effect'
import type { EventFilter, HarnessEvent } from './contracts.ts'

export interface PublishInput {
  readonly source: string
  readonly type: string
  readonly subject?: string | undefined
  readonly data?: HarnessEvent['data'] | undefined
}

export interface EventHub {
  readonly publish: (input: PublishInput) => Effect.Effect<HarnessEvent>
  readonly recent: (filter: EventFilter & { readonly limit?: number }) => Effect.Effect<ReadonlyArray<HarnessEvent>>
  readonly watch: (filter: EventFilter) => Stream.Stream<HarnessEvent>
}

const matchesSource = (patterns: ReadonlyArray<string>, source: string) =>
  patterns.some(pattern => (pattern.endsWith('*') ? source.startsWith(pattern.slice(0, -1)) : pattern === source))

export const matches = (filter: EventFilter, event: HarnessEvent) =>
  (filter.sources === undefined || matchesSource(filter.sources, event.source)) &&
  (filter.types === undefined || filter.types.includes(event.type)) &&
  (filter.after === undefined || event.seq > filter.after)

/**
 * The events behind `events.watch`: a process-wide hub that outlives plugin generations, so a watch restarted on a new
 * generation resumes from its last `seq` out of the retained ring instead of losing what happened during the swap.
 */
export const makeEventHub = (options: { readonly retain: number }): EventHub => {
  const ring: Array<HarnessEvent> = []
  // A lagging watcher loses at most what the ring also forgets, and resumes by `seq` from the ring.
  const live = Effect.runSync(PubSub.sliding<HarnessEvent>(Math.max(1, options.retain)))
  let seq = 0
  return {
    publish: input =>
      Effect.flatMap(Clock.currentTimeMillis, at => {
        seq++
        const event: HarnessEvent = { seq, at, source: input.source, type: input.type, subject: input.subject ?? null, data: input.data ?? null }
        ring.push(event)
        if (ring.length > options.retain) ring.splice(0, ring.length - options.retain)
        return Effect.as(PubSub.publish(live, event), event)
      }),
    recent: filter => Effect.sync(() => ring.filter(event => matches(filter, event)).slice(-(filter.limit ?? 50))),
    // Subscribe before replaying, then drop live events the replay already delivered.
    watch: filter =>
      Stream.unwrap(
        Effect.map(PubSub.subscribe(live), subscription => {
          const replayed = filter.after === undefined ? [] : ring.filter(event => matches(filter, event))
          const last = replayed.at(-1)?.seq ?? filter.after ?? 0
          return Stream.concat(
            Stream.fromIterable(replayed),
            Stream.fromSubscription(subscription).pipe(Stream.filter(event => event.seq > last && matches(filter, event))),
          )
        }),
      ),
  }
}
