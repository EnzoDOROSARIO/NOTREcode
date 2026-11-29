import { tuiPairOp } from '@maocode/tui-mcp/contracts'
import type { TuiActionTool, TuiAnswer, TuiDispatch } from '@maocode/tui-mcp/contracts'
import type { Connection } from '@maocode/sdk/client'
import type { UiController } from '@maocode/ui-control'
import { Effect, type Schema } from 'effect'

/**
 * The terminal's half of the channel: while a lease is live, one fiber polls it for what an agent asked, claims one
 * request at a time and answers from the same registry the palette, the keys and the chip read. The request itself runs
 * in the loop (`runtime.ts`) through `ask`, so an action and a key press are the same update; this file owns only the
 * connection side, and it ends quietly the moment the lease is gone.
 */

/** One action's outcome, from the loop: the frame it drew, or the reason the action refused it. */
export type ActionOutcome = { readonly text: string } | { readonly reason: string }

export interface PairingLoopOptions {
  readonly connection: Connection
  readonly pairing: string
  /**
   * The terminal as a controller: the commands a key press, the palette and a paired agent share, with the authority each
   * one declares and the log of what ran.
   */
  readonly control: UiController
  /** What the terminal's registry declares, for a list request. */
  readonly describe: () => ReadonlyArray<TuiActionTool>
  /** Runs one action against the model the loop holds, and answers with what the terminal shows afterwards. */
  readonly invoke: (request: { readonly action: string; readonly input: Schema.Json }) => Effect.Effect<ActionOutcome>
  /** The frame the terminal shows last, as text. */
  readonly drawn: () => Effect.Effect<string>
}

/** What one action answers, as the channel's own union: a refusal is text, never a fabricated success. */
const answerOf = (asked: ActionOutcome): TuiAnswer => {
  if ('reason' in asked) {
    const refused: TuiAnswer = { _tag: 'Refused', message: asked.reason }
    return refused
  }
  const called: TuiAnswer = { _tag: 'Called', text: asked.text }
  return called
}

/** One claimed request, answered from the terminal's own registry: a list, a readiness check, or the action itself. */
const answerFor = (dispatch: TuiDispatch, options: PairingLoopOptions): Effect.Effect<TuiAnswer> =>
  Effect.gen(function* () {
    if (dispatch._tag === 'List') {
      const listed: TuiAnswer = { _tag: 'Listed', tools: [...options.describe()] }
      return listed
    }
    if (dispatch._tag === 'Check') {
      const ready: TuiAnswer = { _tag: 'Checked' }
      return ready
    }
    return answerOf(yield* options.invoke({ action: dispatch.action, input: dispatch.input }))
  })

/**
 * Polls one lease until it ends. Every answer is claimed first and finished once, the way the channel insists: a ticket
 * is not reusable, and a terminal that answered without claiming is refused.
 */
export const pairingLoop = (options: PairingLoopOptions): Effect.Effect<void> =>
  Effect.gen(function* () {
    while (true) {
      const polled = yield* options.connection.invoke(tuiPairOp, { _tag: 'Poll', pairing: options.pairing }).pipe(Effect.result)
      // A revoked, expired or replaced lease is the normal end of this fiber: the status line already says so.
      if (polled._tag === 'Failure') return
      if (polled.success._tag !== 'Offered') continue
      const ticket = polled.success.ticket
      const claimed = yield* options.connection.invoke(tuiPairOp, { _tag: 'Claim', pairing: options.pairing, ticket }).pipe(Effect.result)
      if (claimed._tag === 'Failure') return
      if (claimed.success._tag !== 'Claimed') continue
      const dispatch = claimed.success.dispatch
      const answer: TuiAnswer = yield* answerFor(dispatch, options)
      yield* options.connection.invoke(tuiPairOp, { _tag: 'Finish', pairing: options.pairing, ticket, answer }).pipe(Effect.ignore)
    }
  }).pipe(
    // A dropped connection ends the lease on the kernel's side too: this fiber stops, and the person's terminal keeps
    // working. There is nothing to report, because a lease that ends is the shape of the feature.
    Effect.catchCause(() => Effect.void),
  )
