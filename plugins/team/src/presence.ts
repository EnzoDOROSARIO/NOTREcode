import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'

/**
 * Who is in a team's threads, as a feed row says it: a count from the host's `presence.list`, and whether a person is
 * there at all. A feed never says who is watching — a teammate watching from another installation is not a member of the
 * caller's roster, and a name would leak more than the team shares. An agent run is the row's `run`, never an audience.
 */

/** How many people watch one thread now, and whether any of them is there. */
export interface FeedAttendance {
  readonly watchers: number
  readonly attended: boolean
}

/** Nobody watches: what a row says when the presence plugin is not served, or nobody has the thread open. */
export const nobodyWatching: FeedAttendance = { watchers: 0, attended: false }

/** The fields of a `presence.list` answer this plugin reads; the presence plugin owns the rest. */
const ListAnswer = Schema.Struct({
  watchers: Schema.Array(Schema.Struct({ participant: Schema.String, kind: Schema.String, stale: Schema.Boolean })),
})
type WatchingNow = typeof ListAnswer.Type
const decodeList = Schema.decodeUnknownOption(ListAnswer)

/** Watcher kinds that are a person at the thread; an agent run or a service is not an audience. */
const people: ReadonlySet<string> = new Set(['human', 'device', 'peer'])

/** The presence behind a feed row: a count per thread, read from the installation that hosts it. */
export class Presence {
  /** One `presence.list` answer as the row says it: distinct people watching, a stale lease left out. */
  static readonly count = (answer: WatchingNow): FeedAttendance => {
    const watching = new Set(answer.watchers.flatMap(watcher => (watcher.stale || !people.has(watcher.kind) ? [] : [watcher.participant])))
    return { watchers: watching.size, attended: watching.size > 0 }
  }

  /**
   * The attendance of each thread, asking `presence.list` once per thread on this installation. A host without the
   * presence plugin, or a read it refuses, leaves the thread out: its row says nobody watches instead of failing.
   */
  static readonly of = (threads: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const found = new Map<string, FeedAttendance>()
      if (threads.length === 0) return found
      const kernel = yield* Kernel
      if (Option.isNone(yield* Effect.option(kernel.operation('presence.list')))) return found
      // One question per thread, answered in order: a count per row and a map that stays deterministic.
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
      for (const thread of threads) {
        const answer = yield* Effect.option(kernel.invokeEncoded('presence.list', { thread }))
        if (Option.isNone(answer)) continue
        const decoded = decodeList(answer.value)
        if (Option.isNone(decoded)) continue
        found.set(thread, Presence.count(decoded.value))
      }

      return found
    })
}
