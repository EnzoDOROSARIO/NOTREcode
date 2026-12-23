import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { type Thread, threadsGet } from './contracts.ts'
import type { ThreadsStore } from './store.ts'

/** What one reference of a batch answered: its thread, no thread by that id, or a read that failed. */
type ThreadRead =
  | { readonly _tag: 'found'; readonly ref: string; readonly thread: Thread }
  | { readonly _tag: 'missing'; readonly ref: string }
  | { readonly _tag: 'skipped'; readonly ref: string }

/**
 * Several threads, each once and in the order asked, as `threads.get` reads one. The ids of this installation's own rows
 * come from one read: a graph of the workspaces names a hundred threads, and a call each cost it seconds on a busy server.
 * Any other reference (a prefix, another machine's thread, a DSH session) goes through `threads.get`, where the plugins
 * that know it answer. Those name a place before a colon, so such a reference never reads a local row.
 */
export const readThreads = Effect.fn('threads read many')(function* (input: {
  readonly store: Pick<ThreadsStore, 'threadsOf'>
  readonly kernel: KernelShape
  readonly refs: ReadonlyArray<string>
}) {
  const refs = [...new Set(input.refs)]
  const rows = yield* input.store.threadsOf(refs.filter(ref => !ref.includes(':')))
  const local = new Map(rows.map(thread => [thread.id, thread]))

  return yield* Effect.forEach(
    refs,
    (ref): Effect.Effect<ThreadRead> => {
      const thread = local.get(ref)
      if (thread !== undefined) return Effect.succeed({ _tag: 'found', ref, thread })
      return input.kernel.invoke(threadsGet, { thread: ref }).pipe(
        Effect.map((found): ThreadRead => ({ _tag: 'found', ref, thread: found })),
        Effect.catchTag('ThreadNotFound', () => Effect.succeed<ThreadRead>({ _tag: 'missing', ref })),
        Effect.orElseSucceed((): ThreadRead => ({ _tag: 'skipped', ref })),
      )
    },
    { concurrency: 8 },
  )
})
