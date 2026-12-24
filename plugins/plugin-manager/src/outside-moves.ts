import { ToCompletion } from '@notrecode/kernel/command-to-completion'
import type { HotSources } from '@notrecode/runtime-contracts/services'
import { type Duration, Effect, Stream } from 'effect'
import { type Hold, LandPolicy } from './auto-restart.ts'
import type { CheckoutUpdate } from './checkout-update.ts'
import type { UpdateApplied } from './contracts.ts'

/**
 * A server that stays on its revision (`notre serve --pinned`) sees no file change, so a checkout moved by anything but its
 * own `installation.update` (`notre-update` in a shell, `jj new main@origin`) used to leave it behind until the next land.
 * These looks take such a move the way an own update is taken: in place when the hot plugins cover it, else by the restart.
 */

type Checkout = Pick<Effect.Success<ReturnType<typeof CheckoutUpdate.make>>, 'changes' | 'followOutside'>

/** Serves a moved checkout in place when the hot watchers cover every file it changed; anything else is the restart's. */
const serveInPlace =
  (hot: HotSources) =>
  ({ directory, files }: { readonly directory: string; readonly files: ReadonlyArray<string> }) =>
    LandPolicy.reachOf({ files, hot: true, covers: served => hot.covers({ root: directory, files: served }) }).pipe(
      Effect.flatMap(reach => (reach === 'in-place' ? hot.release({ reload: true }) : Effect.void)),
    )

const follow = Effect.fn('installation follow outside moves')(function* <R1, R2>(input: {
  readonly checkout: Checkout
  readonly hot: HotSources | null
  /** Whether the generation that set this up still serves; a retired one leaves the move to its successor. */
  readonly current: Effect.Effect<boolean>
  /** Hears each move taken: it asks for the restart when the move needs one. */
  readonly landed: (move: Pick<UpdateApplied, 'from' | 'to' | 'files' | 'problem'>) => Effect.Effect<void, never, R1>
  /** Hears after each look what the move waits for, `null` when nothing does (`UpdateHold.watch`). */
  readonly held: (hold: Hold | null) => Effect.Effect<void, never, R2>
  /** An install that ends moves no ref, and a watch can miss a move: this looks anyway. */
  readonly every: Duration.Input
}) {
  const { hot } = input
  const look = Effect.gen(function* () {
    if (!(yield* input.current)) return
    const found = yield* input.checkout.followOutside({
      moved: move => (hot === null ? Effect.void : Effect.andThen(hot.hold, serveInPlace(hot)(move)).pipe(Effect.ensuring(hot.release({ reload: false })))),
    })
    if (found.kind === 'taken') yield* input.landed(found.move)
    yield* input.held(found.kind === 'waits' ? found.hold : null)
  }).pipe(Effect.catchCause(cause => Effect.logWarning('plugin-manager: looking for a checkout moved from outside failed; the next look retries', cause)))
  // To its end: taking the move can retire the generation this runs in, and nobody else would ask for the restart.
  yield* Stream.merge(Stream.tick(input.every), input.checkout.changes).pipe(Stream.runForEach(() => ToCompletion.run(look)))
})

export const OutsideMoves = { follow, serveInPlace }
