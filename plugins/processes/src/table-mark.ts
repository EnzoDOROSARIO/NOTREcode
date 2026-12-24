import { Clock, Duration, Effect, Stream } from 'effect'

/**
 * The supervisor's process table changes a few times an hour, while whoever follows `processes.watch` looks for a change
 * every two seconds. The supervisor rewrites a small file after each write to its table (`processPaths().mark`), so a
 * look costs that file and the table is read only once it moved.
 */

/** A supervisor that was killed, or whose mark could not be written, moves nothing: the table is read this often anyway. */
export const readAnyway = Duration.seconds(30)

/**
 * One element each time the table has to be read: at the first look, when the mark moved, when `anyway` passed, and at
 * every look while there is no mark (no supervisor yet, or one from before it wrote marks). The mark is read before the
 * table, so a write that lands between the two is seen at the next look.
 */
export const tableReads = <R>(options: {
  readonly mark: Effect.Effect<string | undefined, never, R>
  readonly every: Duration.Duration
  readonly anyway?: Duration.Duration
}): Stream.Stream<void, never, R> =>
  Stream.suspend(() => {
    const anyway = Duration.toMillis(options.anyway ?? readAnyway)
    let last: { readonly mark: string | undefined; readonly at: number } | undefined

    return Stream.tick(options.every).pipe(
      Stream.mapEffect(() =>
        Effect.gen(function* () {
          const mark = yield* options.mark
          const at = yield* Clock.currentTimeMillis
          const due = mark === undefined || last === undefined || last.mark !== mark || at - last.at >= anyway
          if (due) last = { mark, at }

          return due
        }),
      ),
      Stream.filter(due => due),
      Stream.map(() => undefined),
    )
  })
