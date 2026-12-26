import { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Effect } from 'effect'
import {
  maxForkCopies,
  maxPurgeForks,
  type Thread,
  threadsArchive,
  threadsArchiveHolds,
  threadsGet,
  threadsKeepForForks,
  type threadsPurge,
  ThreadsStorageFailure,
} from './contracts.ts'
import type { ThreadsStore } from './store.ts'

type Outcome = typeof threadsPurge.output.Type
type Skip = Outcome['skipped'][number]
type InOrder = <A, E, R>(step: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>

const none: Outcome = { purged: [], skipped: [] }

const joined = (outcomes: ReadonlyArray<Outcome>): Outcome => ({
  purged: outcomes.flatMap(outcome => outcome.purged),
  skipped: outcomes.flatMap(outcome => outcome.skipped),
})

const skip = (thread: string, reason: Skip['reason']): Outcome => ({ purged: [], skipped: [{ thread, reason }] })

/** A thread as the caller may read it, or null: a preview names no thread its caller could not open. */
const readable = (thread: string) => Effect.flatMap(Kernel, kernel => kernel.invoke(threadsGet, { thread })).pipe(Effect.orElseSucceed(() => null))

const storageFailed = (cause: { readonly message: string }) =>
  new ThreadsStorageFailure({ message: `a fork could not be deleted: ${cause.message}`, hint: 'nothing else was deleted; run the purge again' })

/** What a purge of these threads would delete, and the forks that came from each. Changes nothing. */
const preview = Effect.fn('threads purge.preview')(function* (input: { readonly store: ThreadsStore; readonly threads: ReadonlyArray<string> }) {
  const counts = yield* input.store.messageCounts(input.threads)
  const found = yield* Effect.forEach(input.threads, thread =>
    Effect.gen(function* () {
      const known: Thread | null = yield* readable(thread)
      if (known === null) return skip(thread, 'not-found')
      if (known.archivedAt === null) return skip(thread, 'not-archived')
      const forks = yield* input.store.forksOf(thread)
      const named = yield* Effect.forEach(forks.slice(0, maxPurgeForks), fork => readable(fork.id))

      return {
        ...none,
        preview: [
          {
            thread,
            title: known.title,
            messages: counts.get(thread)?.messages ?? 0,
            forkCount: forks.length,
            forks: named.flatMap(fork => (fork === null ? [] : [{ thread: fork.id, title: fork.title }])),
          },
        ],
      }
    }),
  )

  return { ...joined(found), preview: found.flatMap((outcome: Outcome) => outcome.preview ?? []) }
})

/**
 * Copies what plugins keep for the thread's messages to the forks that stay, `maxForkCopies` messages at a time so the server
 * answers in between. All of it is done before the first message goes; a deletion that stopped does it again from the start.
 */
const keepForForks = (input: { readonly store: ThreadsStore; readonly thread: string }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const steps = (yield* input.store.nearestForks(input.thread)).flatMap(fork =>
      Array.from({ length: Math.ceil(fork.upto / maxForkCopies) }, (_, step) => ({
        fork: fork.id,
        range: { after: step * maxForkCopies, upto: Math.min(fork.upto, (step + 1) * maxForkCopies) },
      })),
    )
    yield* Effect.forEach(
      steps,
      step =>
        Effect.gen(function* () {
          const copies = yield* input.store.copiesFor({ ...step, source: input.thread })
          if (copies.length > 0) yield* kernel.invoke(threadsKeepForForks, { copies })
          yield* Effect.yieldNow
        }),
      { concurrency: 1, discard: true },
    )
  }).pipe(
    Effect.mapError(cause =>
      cause._tag === 'ThreadsStorageFailure'
        ? cause
        : new ThreadsStorageFailure({
            message: `what the forks of ${input.thread} need could not be copied: ${cause.message}`,
            hint: 'none of its messages was deleted; run the purge again',
          }),
    ),
  )

/**
 * Deletes the threads, and first the forks the caller named: then no message is handed over to a thread that goes next.
 * Every other fork keeps what it shows. A fork is seldom archived, so it is archived here, unless it holds unfinished work.
 */
const run = Effect.fn('threads purge.run')(function* (input: {
  readonly store: ThreadsStore
  readonly threads: ReadonlyArray<string>
  readonly forks: ReadonlyArray<string>
  readonly inOrder: InOrder
}) {
  const kernel = yield* Kernel
  const purge = (thread: string) =>
    Effect.gen(function* () {
      if (yield* input.inOrder(input.store.beginPurge(thread))) yield* keepForForks({ store: input.store, thread })
      const result = yield* input.store.purge(thread, yield* Clock.currentTimeMillis, input.inOrder)

      return result.purged ? { purged: [thread], skipped: [] } : skip(thread, result.known ? 'not-archived' : 'not-found')
    }).pipe(Effect.uninterruptible)
  const archived = new Set(
    input.forks.length === 0
      ? []
      : (yield* Effect.forEach(input.threads, readable)).flatMap(thread => (thread === null || thread.archivedAt === null ? [] : [thread.id])),
  )
  // Only below a thread this call deletes: a parent that was restored since keeps its forks as well.
  const below = new Set((yield* Effect.forEach([...archived], input.store.forksOf)).flatMap(forks => forks.map(fork => fork.id)))
  const purgeFork = (fork: string) =>
    Effect.gen(function* () {
      const known = yield* readable(fork)
      if (known === null) return skip(fork, 'not-found')
      if (!below.has(fork)) return skip(fork, 'not-a-fork')
      const { holds } = yield* kernel.invoke(threadsArchiveHolds, { thread: fork })
      if (holds.length > 0) return skip(fork, 'held')
      if (known.archivedAt === null) yield* kernel.invoke(threadsArchive, { thread: fork })

      return yield* purge(fork)
    }).pipe(Effect.mapError(cause => (cause._tag === 'ThreadsStorageFailure' ? cause : storageFailed(cause))))
  const threads = new Set(input.threads)
  // Sequential on purpose: a failure names the thread it stopped at. The write order is held for one step at a time.
  const forks = yield* Effect.forEach(new Set(input.forks.filter(fork => !threads.has(fork))), purgeFork, { concurrency: 1 })
  const purged = yield* Effect.forEach(input.threads, purge, { concurrency: 1 })

  return joined([...purged, ...forks])
})

/** `threads.purge`: what it would do, and doing it. */
export const Purge = { preview, run }
