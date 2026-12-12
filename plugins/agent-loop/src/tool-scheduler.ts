import { RunScope } from '@notrecode/runs/authoring'
import { Deferred, Effect } from 'effect'

export interface ToolSlot {
  /** The activity has logged its start, so the next read can enter its own activity. */
  readonly started: Effect.Effect<unknown>
  /** Execution finished; wait for the preceding slot before committing or applying approval. */
  readonly ready: (asks: boolean) => Effect.Effect<void>
}

const serialSlot: ToolSlot = { started: Effect.void, ready: () => Effect.void }

interface IndexedTool<A> {
  readonly call: A
  readonly index: number
}

type RunTool<A, E, R> = (call: A, index: number, slot: ToolSlot) => Effect.Effect<void, E, R>

const runReads = <A, E, R>(tools: ReadonlyArray<IndexedTool<A>>, concurrency: number, run: RunTool<A, E, R>) =>
  Effect.gen(function* () {
    const scope = yield* RunScope
    const slots = yield* Effect.forEach(tools, tool =>
      Effect.gen(function* () {
        return { tool, started: yield* Deferred.make<void>(), finished: yield* Deferred.make<void>(), ready: yield* Deferred.make<void>() }
      }),
    )
    const reading = new Set<Deferred.Deferred<void>>()
    const approvals = new Set<Deferred.Deferred<void>>()
    yield* Effect.forEach(
      slots,
      (slot, offset) => {
        const previous = slots[offset - 1]
        const ordered = previous === undefined ? Effect.void : Deferred.await(previous.finished)
        return Effect.gen(function* () {
          if (previous !== undefined) yield* Deferred.await(previous.started)
          // A read can ask at runtime, even if declared a query. Do not launch more work past that approval.
          for (const approval of approvals) yield* Deferred.await(approval)
          reading.add(slot.ready)
          const ready = (asks: boolean) =>
            Effect.gen(function* () {
              if (asks) approvals.add(slot.finished)
              reading.delete(slot.ready)
              yield* Deferred.succeed(slot.ready, undefined)
              yield* ordered
              // Parking suspends the whole run. Let reads already in flight finish before the driver unwinds.
              if (asks) yield* Effect.forEach(reading, Deferred.await, { discard: true, concurrency })
            })
          yield* run(slot.tool.call, slot.tool.index, { started: Deferred.succeed(slot.started, undefined), ready }).pipe(
            // `runs.skip` can settle the activity without ever calling its body.
            Effect.provideService(RunScope, {
              ...scope,
              settleSkip: (...args) => Effect.andThen(ready(false), scope.settleSkip(...args)),
            }),
          )
          approvals.delete(slot.finished)
          yield* Deferred.succeed(slot.finished, undefined)
          // Replay and skip do not enter the activity body.
          yield* Deferred.succeed(slot.started, undefined)
        })
      },
      { concurrency, discard: true },
    )
  })

export const scheduleTools = <A, E, R, EC, C>(input: {
  readonly calls: ReadonlyArray<A>
  readonly concurrency: number
  readonly isRead: (call: A) => Effect.Effect<boolean, EC, C>
  readonly run: RunTool<A, E, R>
}) =>
  Effect.gen(function* () {
    const scope = yield* RunScope
    if (input.concurrency === 1 || scope.mode !== 'forward') {
      yield* Effect.forEach(input.calls, (call, index) => input.run(call, index, serialSlot), { discard: true, concurrency: 1 })
      return
    }
    const tools = yield* Effect.forEach(input.calls, (call, index) => Effect.map(input.isRead(call), isRead => ({ call, index, isRead })))
    const groups: Array<Array<IndexedTool<A>>> = []
    let reads: Array<IndexedTool<A>> | undefined
    for (const tool of tools) {
      if (!tool.isRead) {
        reads = undefined
        groups.push([tool])
        continue
      }
      if (reads === undefined) {
        reads = []
        groups.push(reads)
      }
      reads.push(tool)
    }
    yield* Effect.forEach(
      groups,
      (group): Effect.Effect<void, E, R | RunScope> => {
        const first = group[0]
        if (first === undefined) return Effect.void
        if (group.length === 1) return input.run(first.call, first.index, serialSlot)
        return runReads(group, input.concurrency, input.run)
      },
      { discard: true, concurrency: 1 },
    )
  })
