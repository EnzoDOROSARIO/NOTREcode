import { Deferred, type Duration, Effect } from 'effect'

interface SlotWaiter {
  readonly runId: string
  readonly createdAt: number
  /** Ends its current pause, so it looks at the line again. */
  nudge: Deferred.Deferred<void>
}

/** What asking the runs table for a slot answered: held now, none free, or the run no longer needs one. */
type SlotReservation = 'held' | 'full' | 'gone'

/**
 * The agent turns this process has waiting for a slot (`maxRunningTurns`), oldest first. How many run is never counted
 * here: several servers drive turns on one database, so a slot is taken in the runs table, where every server's turns
 * are (`Journal.reserveSlot`). Shared by every plugin generation on one database, so a config apply drops no waiting
 * turn; each generation sets the cap it was configured with.
 */
interface SlotLine {
  limit: number | undefined
  readonly waiting: Array<SlotWaiter>
}

/** The oldest waiting turn asks again now; the others wait behind it. */
const nudgeFirst = (line: SlotLine) =>
  Effect.suspend(() => {
    const first = line.waiting[0]
    return first === undefined ? Effect.void : Effect.asVoid(Deferred.succeed(first.nudge, undefined))
  })

/** A new cap applies at once: raising or removing it starts the turns it now admits. */
const setLimit = (input: { readonly line: SlotLine; readonly limit: number | undefined }) =>
  Effect.suspend(() => {
    input.line.limit = input.limit
    return nudgeFirst(input.line)
  })

const isWaiting = (input: { readonly line: SlotLine; readonly runId: string }) => input.line.waiting.some(waiter => waiter.runId === input.runId)

/** Takes a waiting run out of the line (it settled without a slot, e.g. a cancel): its wait ends with `onGone`. */
const withdraw = (input: { readonly line: SlotLine; readonly runId: string }) =>
  Effect.suspend(() => {
    const index = input.line.waiting.findIndex(waiter => waiter.runId === input.runId)
    const [waiter] = index === -1 ? [] : input.line.waiting.splice(index, 1)
    return waiter === undefined ? Effect.void : Effect.andThen(Deferred.succeed(waiter.nudge, undefined), nudgeFirst(input.line))
  })

/**
 * Runs `use` holding one slot, waiting in line (oldest `createdAt` first) while `reserve` finds none free. Only the first
 * in line asks: when a turn here ends, and every `retryEvery` for a slot another server freed. A run withdrawn or settled
 * while it waits gets `onGone`. An interrupted wait leaves the line; a reserved slot is always given back.
 */
const withSlot = <A, E, R, A2, E2, R2, E3, R3>(input: {
  readonly line: SlotLine
  readonly runId: string
  readonly createdAt: number
  readonly retryEvery: Duration.Input
  readonly reserve: Effect.Effect<SlotReservation, E3, R3>
  /** Gives back a reservation `use` never turned into a drive. */
  readonly release: Effect.Effect<void, never, R3>
  readonly use: Effect.Effect<A, E, R>
  readonly onGone: Effect.Effect<A2, E2, R2>
}): Effect.Effect<A | A2, E | E2 | E3, R | R2 | R3> =>
  Effect.uninterruptibleMask(restore =>
    Effect.gen(function* () {
      const line = input.line
      const waiter: SlotWaiter = { runId: input.runId, createdAt: input.createdAt, nudge: yield* Deferred.make<void>() }
      const after = line.waiting.findIndex(other => other.createdAt > waiter.createdAt)
      line.waiting.splice(after === -1 ? line.waiting.length : after, 0, waiter)
      const leaveLine = Effect.suspend(() => {
        const index = line.waiting.indexOf(waiter)
        if (index === -1) return Effect.void
        line.waiting.splice(index, 1)
        return nudgeFirst(line)
      })
      const inTurn = Effect.gen(function* () {
        while (line.waiting.includes(waiter)) {
          const nudge = yield* Deferred.make<void>()
          // Set before asking, so a slot freed while the table answers is not missed.
          waiter.nudge = nudge
          if (line.waiting[0] !== waiter) {
            yield* restore(Deferred.await(nudge))
            continue
          }
          const answer = yield* input.reserve
          if (answer !== 'full') return answer
          yield* restore(Effect.raceFirst(Deferred.await(nudge), Effect.sleep(input.retryEvery)))
        }

        return 'gone' as const
      })
      const reserved = yield* inTurn.pipe(Effect.ensuring(leaveLine))

      if (reserved === 'gone') return yield* restore(input.onGone)

      return yield* restore(input.use).pipe(Effect.ensuring(Effect.andThen(input.release, nudgeFirst(line))))
    }),
  )

/** The line of agent turns waiting for one of the installation's `maxRunningTurns` slots. */
export class RunSlots {
  /** What `runs.get` and `runs.list` say about a turn that waits for a free slot. */
  static readonly waitingReason = 'waiting for a run slot'
  static readonly make = (): SlotLine => ({ limit: undefined, waiting: [] })
  static readonly setLimit = setLimit
  static readonly isWaiting = isWaiting
  static readonly withdraw = withdraw
  static readonly withSlot = withSlot
}

export type { SlotLine }
