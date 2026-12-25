import { Deferred, type Duration, Effect } from 'effect'
import type { SlotPlace } from './slot-place.ts'

interface SlotWaiter {
  readonly runId: string
  readonly createdAt: number
  /** Its place among the runs as written (`Journal.writtenAs`): the first of two queued in the same millisecond. */
  readonly written: number
  /** Whether its thread goes first now: read again at each look at the line, so a mark set while it waits counts. */
  readonly readFirst: Effect.Effect<boolean>
  goesFirst: boolean
  /** Ends its current pause, so it looks at the line again. */
  nudge: Deferred.Deferred<void>
}

/** A waiting turn's place, as the installation's line orders it. */
type SlotTurn = Pick<SlotWaiter, 'runId' | 'createdAt' | 'written' | 'goesFirst'>

/** What asking the runs table for a slot answered: held now, none free, or the run no longer needs one. */
type SlotReservation = 'held' | 'full' | 'gone'

/**
 * The agent turns this process has waiting for a slot (`maxRunningTurns`): those whose thread goes first, then oldest
 * first. Neither how many run nor who waits elsewhere is known here: several servers drive turns on one database, so the
 * places (`Journal.standInLine`) and the slots (`Journal.reserveSlot`) are in it, in this same order. Shared by every
 * plugin generation on one database, so a config apply drops no waiting turn; each generation sets the cap it was
 * configured with.
 */
interface SlotLine {
  limit: number | undefined
  readonly waiting: Array<SlotWaiter>
}

/** The order turns start in; `Journal.reserveSlot` and `Journal.line` sort the whole installation's the same way. */
const inOrder = (left: SlotTurn, right: SlotTurn) =>
  Number(right.goesFirst) - Number(left.goesFirst) || left.createdAt - right.createdAt || left.written - right.written

/** Reads every waiting turn's mark again and puts the line in order; answers the turns in it. */
const reorder = Effect.fnUntraced(function* (line: SlotLine) {
  yield* Effect.forEach(
    [...line.waiting],
    waiter =>
      Effect.map(waiter.readFirst, first => {
        waiter.goesFirst = first
      }),
    { discard: true, concurrency: 8 },
  )
  line.waiting.sort(inOrder)

  return line.waiting.map(({ runId, createdAt, written, goesFirst }): SlotTurn => ({ runId, createdAt, written, goesFirst }))
})

/** The first waiting turn asks again now; the others wait behind it. */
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
 * Runs `use` holding one slot, waiting in line while `reserve` finds none free for it. Only the first in line here asks:
 * when a turn here ends, and every `retryEvery` for a slot another server freed; it then says for all of them that they
 * still wait (`stand`). A run withdrawn or settled while it waits gets `onGone`. An interrupted wait leaves the line; a
 * reserved slot is always given back.
 */
const withSlot = <A, E, R, A2, E2, R2, E3, R3>(input: {
  readonly line: SlotLine
  readonly runId: string
  readonly createdAt: number
  readonly written: number
  readonly goesFirst: Effect.Effect<boolean>
  readonly retryEvery: Duration.Input
  readonly reserve: (turn: SlotTurn) => Effect.Effect<SlotReservation, E3, R3>
  /** Writes down that these turns wait, for the other servers and for whoever reads their place. */
  readonly stand: (turns: ReadonlyArray<SlotTurn>) => Effect.Effect<void, E3, R3>
  /** Takes the turn's place out of the installation's line. */
  readonly leave: Effect.Effect<void, never, R3>
  /** Gives back a reservation `use` never turned into a drive. */
  readonly release: Effect.Effect<void, never, R3>
  readonly use: Effect.Effect<A, E, R>
  readonly onGone: Effect.Effect<A2, E2, R2>
}): Effect.Effect<A | A2, E | E2 | E3, R | R2 | R3> =>
  Effect.uninterruptibleMask(restore =>
    Effect.gen(function* () {
      const line = input.line
      const waiter: SlotWaiter = {
        runId: input.runId,
        createdAt: input.createdAt,
        written: input.written,
        readFirst: input.goesFirst,
        goesFirst: yield* input.goesFirst,
        nudge: yield* Deferred.make<void>(),
      }
      line.waiting.push(waiter)
      line.waiting.sort(inOrder)
      let stood = false
      const leaveLine = Effect.suspend(() => {
        const index = line.waiting.indexOf(waiter)
        if (index !== -1) line.waiting.splice(index, 1)
        return Effect.andThen(stood ? input.leave : Effect.void, index === -1 ? Effect.void : nudgeFirst(line))
      })
      const inTurn = Effect.gen(function* () {
        while (line.waiting.includes(waiter)) {
          const nudge = yield* Deferred.make<void>()
          // Set before asking, so a slot freed while the table answers is not missed.
          waiter.nudge = nudge
          if (line.waiting[0] === waiter) {
            const answer = yield* input.reserve(waiter)
            if (answer !== 'full') return answer
          }
          // Every turn says so itself once, to have a place at once; from then on the first in line does it for all.
          if (line.waiting[0] === waiter || !stood) {
            stood = true
            yield* input.stand(yield* reorder(line))
          }
          if (line.waiting[0] === waiter) {
            yield* restore(Effect.raceFirst(Deferred.await(nudge), Effect.sleep(input.retryEvery)))
            continue
          }
          // Another turn is first, maybe since this look: it asks now, in place of this one.
          yield* nudgeFirst(line)
          yield* restore(Deferred.await(nudge))
        }

        return 'gone' as const
      })
      const reserved = yield* inTurn.pipe(Effect.ensuring(leaveLine))

      if (reserved === 'gone') return yield* restore(input.onGone)

      return yield* restore(input.use).pipe(Effect.ensuring(Effect.andThen(input.release, nudgeFirst(line))))
    }),
  )

/** Each turn's place in the installation's line, by run. */
const places = (input: {
  readonly turns: ReadonlyArray<{ readonly runId: string; readonly goesFirst: boolean }>
  readonly working: number
  readonly limit: number | undefined
}): ReadonlyMap<string, SlotPlace> =>
  new Map(
    input.turns.map((turn, index) => {
      const place = { at: index + 1, of: input.turns.length, working: input.working, first: turn.goesFirst }
      return [turn.runId, input.limit === undefined ? place : { ...place, limit: input.limit }]
    }),
  )

/** The line of agent turns waiting for one of the installation's `maxRunningTurns` slots. */
export class RunSlots {
  static readonly make = (): SlotLine => ({ limit: undefined, waiting: [] })
  static readonly setLimit = setLimit
  static readonly isWaiting = isWaiting
  static readonly withdraw = withdraw
  static readonly withSlot = withSlot
  /** What `runs.get` and `runs.list` say about a turn that waits for a free slot; `SlotWords` has it in words. */
  static readonly places = places
}

export type { SlotLine }
