import type { PlacementFacts } from '@notrecode/threads/facts'
import { Context, Effect, Option } from 'effect'

export interface KeptPlacementsShape {
  /** The threads' states: the kept ones, and one read of the others. A thread that has none is left out. */
  readonly of: <R>(
    threads: ReadonlyArray<string>,
    read: (missing: ReadonlyArray<string>) => Effect.Effect<Option.Option<ReadonlyArray<PlacementFacts>>, never, R>,
  ) => Effect.Effect<ReadonlyMap<string, PlacementFacts>, never, R>
  /** These threads moved: their next look reads them, also when a read of them is under way. */
  readonly forget: (threads: Iterable<string>) => void
  readonly forgetAll: () => void
}

/**
 * The states of the subagents one viewer's open pages show, kept until the subagent moves. Only the shared watch keeps
 * them, as it alone hears what moves, and it forgets all of them every 30 seconds: some of a state changes by time (a
 * wake that never came), and a change nobody announced must not stay wrong longer. A read that fails keeps nothing.
 */
const make = (): KeptPlacementsShape => {
  const kept = new Map<string, PlacementFacts | null>()
  /** The read each thread is asked in now; a thread that moves meanwhile leaves it, and its answer is not kept. */
  const asked = new Map<string, object>()

  return {
    of: (threads, read) =>
      Effect.gen(function* () {
        const unique = [...new Set(threads)]
        const known = unique.flatMap(thread => kept.get(thread) ?? [])
        const missing = unique.filter(thread => !kept.has(thread))
        if (missing.length === 0) return new Map(known.map(facts => [facts.thread, facts]))
        const token = {}
        for (const thread of missing) asked.set(thread, token)
        const found = yield* read(missing)
        const facts = new Map(Option.getOrElse(found, () => []).map(each => [each.thread, each]))
        for (const thread of missing) {
          if (asked.get(thread) !== token) continue
          asked.delete(thread)
          if (Option.isSome(found)) kept.set(thread, facts.get(thread) ?? null)
        }

        return new Map([...known.map(each => [each.thread, each] as const), ...facts])
      }),
    forget: threads => {
      for (const thread of threads) {
        kept.delete(thread)
        asked.delete(thread)
      }
    },
    forgetAll: () => {
      kept.clear()
      asked.clear()
    },
  }
}

/** The kept states a read may use: the shared watch's own; every other read has none and asks for each state. */
const Current = Context.Reference<KeptPlacementsShape | undefined>('notrecode/delegation/KeptPlacements', { defaultValue: () => undefined })

export const KeptPlacements = { make, Current }
