import type { TuiLoop, TuiLoopFrame } from '@notrecode/cli-plugin/tui'
import type { Connection } from '@notrecode/sdk/client'
import type { Effect } from 'effect'
import { runCommand, subscriptionStream } from './app/commands.ts'
import { step } from './app/loop.ts'
import { type Command, type Model, type Msg, type Subscription, TuiModel } from './app/model.ts'
import { darkTheme } from './app/theme.ts'
import { type Frame, type Hit, view } from './app/view.ts'
import { makeInputDecoder } from './input/keys.ts'
import { type Cursor, Paint } from './render/paint.ts'
import { Canvas, type Screen } from './render/screen.ts'
import type { ColorDepth } from './render/style.ts'

/**
 * The loop as data (`TuiLoop`, `@notrecode/cli-plugin/tui`): what a plugin that folds or records a session drives — the
 * same `step`, `view`, `Paint.frame`, `runCommand` and `subscriptionStream` the runtime runs, so a replay's frames are
 * the frames a terminal received.
 */

/** A drawn frame as a plugin reads it: the cells as plain text, and the bytes the loop wrote for it. */
export const loopFrame = (frame: Frame, bytes: string): TuiLoopFrame => ({
  width: frame.screen.width,
  height: frame.screen.height,
  text: Canvas.toPlainText(frame.screen),
  bytes,
})

const makePainter = (depth: ColorDepth) => {
  let previous: Screen | undefined
  let previousCursor: Cursor = null
  return {
    paint: (drawn: Frame): TuiLoopFrame => {
      const bytes = Paint.frame({ previous, next: drawn.screen, depth, cursor: drawn.cursor, previousCursor })
      previous = drawn.screen
      previousCursor = drawn.cursor
      return loopFrame(drawn, bytes)
    },
  }
}

export const tuiLoop: TuiLoop<Model, ReadonlyArray<Hit>, Subscription, Command, Connection, Frame> = {
  initial: (size: { readonly width: number; readonly height: number }): Model =>
    TuiModel.initial({ width: size.width, height: size.height, channel: 'remote' }),
  step: (model: Model, message: Msg, hits: ReadonlyArray<Hit>) => step(model, message, hits),
  view: (model: Model) => {
    const drawn = view(model, darkTheme)
    return { drawn, hits: drawn.hits }
  },
  subscriptions: (model: Model): ReadonlyArray<Subscription> => TuiModel.subscriptions(model),
  subscriptionKey: (subscription: Subscription) => subscription.key,
  subscriptionTag: (subscription: Subscription) => subscription._tag,
  subscribe: (connection: Connection, subscription: Subscription) => subscriptionStream(connection, subscription),
  commandName: (command: Command) => ('operation' in command ? `${command._tag} ${command.operation}` : command._tag),
  isInterrupt: (command: Command) => command._tag === 'Interrupt',
  runCommand: (connection: Connection, command: Command, emit: (message: Msg) => Effect.Effect<void>) => runCommand(connection, command, emit),
  painter: makePainter,
  inputDecoder: makeInputDecoder,
  enterScreen: options => Paint.enter(options),
  exitScreen: options => Paint.exit(options),
}
