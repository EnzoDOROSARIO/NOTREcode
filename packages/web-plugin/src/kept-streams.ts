import { type Cause, Duration, Effect, Fiber, Queue, Stream } from 'effect'

interface Running<A> {
  readonly queue: Queue.Queue<A, Cause.Done>
  readonly source: Fiber.Fiber<void>
  consumers: number
  /** Bumped by every attach: a teardown scheduled before it sees a newer attach and leaves the source running. */
  generation: number
}

/**
 * Live streams that outlive the Subscription reading them (plans/17 WB5). A tab hands the shell its streams as
 * `Subscription.make(key, [threadId, opened, replay], …)`: when one of those values changes — the thread reopened, the
 * tab switched to a recording — the shell builds the stream again, and `agent.events` has no replay, so the chunks sent
 * while the first stream was gone never reached the live preview. Here each key's source runs once into a queue: a
 * restarted Subscription reattaches to the same queue and reads on from where the last one stopped, so nothing is
 * dropped or delivered twice. A key nobody reads for `grace` is stopped (its tab closed or moved to another thread).
 */
export const makeKeptStreams = <A>(options: { readonly grace: Duration.Input }) => {
  const running = new Map<string, Running<A>>()

  const release = (key: string, entry: Running<A>) =>
    Effect.suspend(() => {
      entry.consumers -= 1
      if (entry.consumers > 0) return Effect.void
      const seen = entry.generation
      return Effect.sleep(options.grace).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (entry.consumers > 0 || entry.generation !== seen || running.get(key) !== entry) return Effect.void
            running.delete(key)
            return Fiber.interrupt(entry.source).pipe(Effect.andThen(Queue.shutdown(entry.queue)))
          }),
        ),
        Effect.forkDetach,
        Effect.asVoid,
      )
    })

  /** The stream for `key`: `source` starts on the first read and keeps running across the reader's restarts. */
  const stream = <R>(key: string, source: Stream.Stream<A, never, R>): Stream.Stream<A, never, R> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const known = running.get(key)
        const entry =
          known ??
          (yield* Effect.gen(function* () {
            const queue = yield* Queue.unbounded<A, Cause.Done>()
            let created: Running<A> | undefined
            // A source that ends (a failure reported as a Message, then the end) is forgotten: the next read starts it again.
            const forget = Effect.sync(() => {
              if (created !== undefined && running.get(key) === created) running.delete(key)
            })
            const fiber = yield* Stream.runIntoQueue(source, queue).pipe(Effect.ensuring(forget), Effect.forkDetach)

            const entry: Running<A> = { queue, source: fiber, consumers: 0, generation: 0 }
            created = entry
            running.set(key, entry)
            return entry
          }))

        entry.consumers += 1
        entry.generation += 1
        return Stream.fromQueue(entry.queue).pipe(Stream.ensuring(release(key, entry)))
      }),
    )

  return { stream, size: () => running.size }
}

/**
 * The same book without keeping anything: a replay (`plugins/threads/src/ui/thread-view-part.ts` `replay`) has no live gap to bridge, so it
 * reads the recorded stream directly. Nothing is forked, no queue outlives the reader, and a second read starts the
 * source again instead of reattaching to it — playback must not depend on a grace timer the archive never recorded.
 */
export const directStreams = {
  stream: <A, R>(_key: string, source: Stream.Stream<A, never, R>): Stream.Stream<A, never, R> => source,
  size: (): number => 0,
}
