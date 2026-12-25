import { CallerGrant, CallerOwner, CallerSession, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Cause, Clock, Context, Effect, Exit, Option, Queue, Scope, Semaphore, Stream, Tracer } from 'effect'

/** An answer older than this is read again when a page opens on it: some of what a row shows changes by time alone. */
const freshMillis = 30_000

/** The threads the pages of one viewer follow now, and the last answer of each. */
export interface Followed<A> {
  readonly threads: () => ReadonlyArray<string>
  readonly answer: (threadId: string) => A | undefined
}

interface SharedSubagentsOptions<A, R, M> {
  /** What the reads of one viewer keep between them; made when their first page opens, gone with the last. */
  readonly memory: () => M
  /** A thread's answer as its viewer sees it; none when it cannot be read. */
  readonly read: (threadId: string, memory: M) => Effect.Effect<Option.Option<A>, never, R>
  /** The followed threads to read again, as they change. Runs once per viewer, for as long as a page of theirs is open. */
  readonly moves: (followed: Followed<A>, memory: M) => Stream.Stream<ReadonlyArray<string>, never, R>
}

interface Page<R> {
  readonly threads: ReadonlySet<string>
  readonly context: Context.Context<R>
  readonly sent: Map<string, string>
  readonly due: Set<string>
  readonly wake: Queue.Queue<void>
}

interface Viewer<A, R, M> {
  readonly memory: M
  readonly pages: Set<Page<R>>
  readonly kept: Map<string, { readonly answer: A; readonly text: string; readonly readAt: number }>
  readonly reading: Semaphore.Semaphore
  readonly scope: Scope.Closeable
}

/**
 * Whose rights a read runs with, by the rule of the transport's stream hub: participant, scope, owner flag and grant.
 * Two callers share an answer only when all of it is equal, so one with less access never gets what another one read.
 */
const viewerKey = Effect.gen(function* () {
  const { participant, scope } = yield* CurrentInvocation
  const grant = yield* CallerGrant

  return JSON.stringify([
    participant,
    Object.entries(scope).toSorted(([a], [b]) => a.localeCompare(b)),
    grant === undefined ? null : [...grant].toSorted(),
    yield* CallerOwner,
    (yield* CallerSession) !== undefined,
  ])
})

/**
 * One reader of the threads' subagents per viewer, however many pages and islands watch. A thread two pages follow is
 * read once and the answer goes to both. Each page is sent only what differs from the last answer it got. A read runs as
 * a page that is still open, and the last page that leaves ends the reader and drops its answers.
 *
 * The transport's stream hub cannot do this: it shares a whole input, and pages follow different threads; and it gives
 * a late subscriber the next element only, while a page that opens needs the last answer of each of its threads.
 */
const make = Effect.fn('subagents shared reader')(function* <A, R, M>(options: SharedSubagentsOptions<A, R, M>) {
  const within = yield* Effect.scope
  const viewers = new Map<string, Viewer<A, R, M>>()

  const publish = (viewer: Viewer<A, R, M>, threadId: string) => {
    const text = viewer.kept.get(threadId)?.text
    if (text === undefined) return
    for (const page of viewer.pages) {
      if (!page.threads.has(threadId) || page.sent.get(threadId) === text) continue
      page.due.add(threadId)
      Queue.offerUnsafe(page.wake, undefined)
    }
  }

  /** Reads the threads `pick` names once the read before it is done, so two pages that open together read a thread once. */
  const refresh = (viewer: Viewer<A, R, M>, pick: (now: number) => ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const readAt = yield* Clock.currentTimeMillis
      const found = yield* Effect.forEach(
        pick(readAt),
        threadId => {
          const reader = [...viewer.pages].find(page => page.threads.has(threadId))
          if (reader === undefined) return Effect.succeed({ threadId, answer: Option.none<A>() })
          return options.read(threadId, viewer.memory).pipe(
            Effect.provideContext(reader.context),
            Effect.map(answer => ({ threadId, answer })),
          )
        },
        { concurrency: 4 },
      )
      for (const { threadId, answer } of found) {
        if (Option.isNone(answer) || ![...viewer.pages].some(page => page.threads.has(threadId))) continue
        viewer.kept.set(threadId, { answer: answer.value, text: JSON.stringify(answer.value), readAt })
        publish(viewer, threadId)
      }
    }).pipe(viewer.reading.withPermits(1))

  const open = (context: Context.Context<R>) =>
    Effect.gen(function* () {
      const viewer: Viewer<A, R, M> = {
        memory: options.memory(),
        pages: new Set(),
        kept: new Map(),
        reading: yield* Semaphore.make(1),
        scope: yield* Scope.fork(within),
      }
      const followed: Followed<A> = {
        threads: () => [...new Set([...viewer.pages].flatMap(page => [...page.threads]))],
        answer: threadId => viewer.kept.get(threadId)?.answer,
      }
      // A reader that several pages wait for never stays stopped: it follows again, then reads all of them once.
      const follow = (again: boolean) =>
        Stream.merge(options.moves(followed, viewer.memory), again ? Stream.sync(followed.threads) : Stream.empty).pipe(
          Stream.filter(ids => ids.length > 0),
          Stream.runForEach(ids => refresh(viewer, () => ids)),
          Effect.catchCause(cause =>
            Cause.hasInterrupts(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning('delegation: following the subagents of the open pages stopped; it restarts in 5 seconds', cause),
          ),
          Effect.andThen(Effect.sleep('5 seconds')),
        )
      yield* follow(false).pipe(
        Effect.andThen(Effect.forever(Effect.suspend(() => follow(true)))),
        Effect.provideContext(context),
        Effect.withSpan('subagents watch', { root: true }),
        Effect.forkIn(viewer.scope),
      )

      return viewer
    })

  const opening = yield* Semaphore.make(1)

  /** The viewer's reader with this page added to it; it ends with the last page that leaves. */
  const join = (key: string, page: Page<R>) =>
    Effect.acquireRelease(
      Effect.gen(function* () {
        const viewer = viewers.get(key) ?? (yield* open(page.context))
        viewers.set(key, viewer)
        viewer.pages.add(page)

        return viewer
      }).pipe(opening.withPermits(1)),
      viewer =>
        Effect.gen(function* () {
          viewer.pages.delete(page)
          const left = new Set([...viewer.pages].flatMap(other => [...other.threads]))
          for (const threadId of viewer.kept.keys()) if (!left.has(threadId)) viewer.kept.delete(threadId)
          if (viewer.pages.size > 0) return
          viewers.delete(key)
          yield* Scope.close(viewer.scope, Exit.void)
        }).pipe(opening.withPermits(1)),
    )

  const watch = (threadIds: ReadonlyArray<string>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const page: Page<R> = {
          threads: new Set(threadIds),
          // SAFETY: only the page's own span is taken out, which no R names; a read then shows under the shared reader that made it.
          context: Context.omit(Tracer.ParentSpan)(yield* Effect.context<R>()) as Context.Context<R>,
          sent: new Map(),
          due: new Set(),
          wake: yield* Queue.sliding<void>(1),
        }
        const viewer = yield* join(yield* viewerKey, page)
        for (const threadId of page.threads) publish(viewer, threadId)

        const answers = Stream.fromQueue(page.wake).pipe(
          Stream.flatMap(() => {
            const events = [...page.due].flatMap(threadId => {
              const kept = viewer.kept.get(threadId)
              if (kept === undefined || page.sent.get(threadId) === kept.text) return []
              page.sent.set(threadId, kept.text)
              return [{ threadId, answer: kept.answer }]
            })
            page.due.clear()
            return Stream.fromIterable(events)
          }),
        )
        const first = refresh(viewer, now =>
          [...page.threads].filter(threadId => {
            const kept = viewer.kept.get(threadId)
            return kept === undefined || now - kept.readAt >= freshMillis
          }),
        ).pipe(Effect.withSpan('subagents watch opens', { attributes: { threads: page.threads.size } }))

        return Stream.merge(answers, Stream.drain(Stream.fromEffect(first)))
      }),
    )

  return { watch, viewers: () => viewers.size }
})

export const SharedSubagents = { make, viewerKey }
