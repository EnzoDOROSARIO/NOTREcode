import { settled } from '@notrecode/runtime-contracts/settled'
import { Duration, Effect, Queue, Ref, Schema, Stream } from 'effect'
import { PageVisibility } from './visibility.ts'

/** A read the server never answered: it counts as failed, so the reads after it still run. */
class ReadTimedOut extends Schema.TaggedError<ReadTimedOut>()('ReadTimedOut', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A read that takes longer than this has lost its answer: the slowest page reads take a few seconds. */
const longestRead = Duration.seconds(15)

/** How long the first read waits for the word of a watch that opens with one: a watch that says nothing must not hide the view. */
const longestWord = Duration.seconds(2)

/**
 * A read a view keeps up to date: once at the start, then once more after each burst of `changes`. A running read always
 * finishes, and what changed meanwhile brings one more read after it, once the changes are quiet for 150 ms or 2 s after
 * the first. Restarting the read on each change instead never answers while changes come faster than the read.
 *
 * Give it to a `Subscription` keyed by what the read is for (a filter, a file, a thread): another key ends this read, so
 * its late answer is never shown. A counter in the key reads at once for a person's own action (Retry). A hidden browser
 * tab reads nothing, and once when it is shown again.
 *
 * `opensWithWord`: the watch behind `changes` says where things stand as soon as it opens (`processes.watch`,
 * `triggers.watch`). The first read then follows that word, so it is one read and not one before the word and one for it.
 *
 * `alreadyRead`: the view holds an answer when it starts to follow (a folder just listed), so the first read is the one for
 * the first change. A tab that comes back from hidden still reads at once: what changed meanwhile was not heard.
 *
 * A failed read becomes `failed`'s message, or none: the view keeps what it shows, and the next change reads again.
 */
const followLiveRead = <A, E, R, E2, R2, F = never>(options: {
  readonly changes: Stream.Stream<unknown, E, R>
  readonly read: Effect.Effect<A, E2, R2>
  readonly failed?: (error: E | E2 | ReadTimedOut) => F
  readonly opensWithWord?: boolean
  readonly alreadyRead?: boolean
}): Stream.Stream<A | F, never, R | R2> => {
  const { failed } = options
  const answersTo = (error: E | E2 | ReadTimedOut): ReadonlyArray<F> => (failed === undefined ? [] : [failed(error)])
  const answers = options.read.pipe(
    Effect.timeoutOrElse({
      duration: longestRead,
      orElse: () =>
        Effect.fail(
          new ReadTimedOut({
            message: `the server did not answer within ${Duration.toSeconds(longestRead)} seconds`,
            hint: 'try again in a moment',
          }),
        ),
    }),
    Effect.match({ onSuccess: (answer): ReadonlyArray<A | F> => [answer], onFailure: answersTo }),
  )

  const follow = (held: Ref.Ref<boolean>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Followed before the first read starts, so a change during that read is not missed.
        const changed = yield* Stream.toQueue(options.changes, { capacity: 1, strategy: 'sliding' })
        // A watch that failed or ended says no word: the read goes out at once, and `again` tells the failure.
        if (options.opensWithWord === true) yield* Queue.take(changed).pipe(Effect.timeoutOption(longestWord), Effect.ignore)
        const again = Stream.fromQueue(changed).pipe(settled({ quiet: '150 millis', atMost: '2 seconds' }))

        // Only the start holds an answer: a later follow is a tab that came back.
        const first = (yield* Ref.getAndSet(held, false)) ? Stream.empty : Stream.succeed<unknown>(undefined)

        return Stream.concat(first, again).pipe(
          Stream.mapEffect(() => answers),
          Stream.catch(error => Stream.succeed(answersTo(error))),
          Stream.flattenIterable,
        )
      }),
    )

  return Stream.unwrap(
    // A view that starts in a hidden tab hears nothing until it is shown, so it reads then.
    Effect.sync(() => options.alreadyRead === true && PageVisibility.now()).pipe(
      Effect.flatMap(Ref.make),
      Effect.map(held => PageVisibility.follow(follow(held))),
    ),
  )
}

/** The reads of a live view, each finished before the next. */
export class LiveRead {
  static readonly follow = followLiveRead
}
