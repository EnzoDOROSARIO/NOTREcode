import { Effect, Predicate } from 'effect'
import type { whiteboardOpen } from './contracts.ts'

type Opened = typeof whiteboardOpen.output.Type

/** A board opened to look at only: no first copy was written, so there is no summary to show; the drawing is read apart. */
export interface LookOnly {
  readonly shared: false
  readonly notice: string
}

/** What a person who may only look at a board is told above it: the drawing shows, the editor does not take strokes. */
export const lookOnlyNotice = 'You may look at this board, not draw on it.'

/**
 * Opening a board to draw writes its first copy, so it needs the right to draw. A person refused that right still sees
 * the drawing: the board opens to look at only (`shared: false`), as a board that cannot be shared does, never an error.
 */
export const openOrLook = <E, R>(open: Effect.Effect<Opened, E, R>): Effect.Effect<Opened | LookOnly, E, R> =>
  open.pipe(
    Effect.catchIf(
      error => Predicate.isTagged(error, 'OperationDenied'),
      (): Effect.Effect<LookOnly> => Effect.succeed({ shared: false, notice: lookOnlyNotice }),
    ),
  )
