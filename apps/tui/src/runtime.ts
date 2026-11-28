import type { Connection } from '@maocode/sdk/client'
import { Effect, Fiber, Queue, Stream } from 'effect'
import * as Terminal from 'effect/Terminal'
import type * as Commands from './app/commands.ts'
import { Layout } from './app/layout.ts'
import { type Model, type Msg, TuiModel } from './app/model.ts'
import { type Copy, Selection } from './app/selection.ts'
import { monoTheme, themeFor, type Theme } from './app/theme.ts'
import { step } from './app/loop.ts'
import { type Frame, type Hit, view } from './app/view.ts'
import { makeInputDecoder } from './input/keys.ts'
import { makeRawDecoder } from './input/raw.ts'
import { type Cursor, Paint } from './render/paint.ts'
import type { Screen } from './render/screen.ts'
import type { ColorDepth } from './render/style.ts'

export interface TuiOptions {
  /** Where every call goes: `connectLocal(...).effect`, `connect(url, { token })` then `.effect`, or `kernelConnection`. */
  readonly connection: Connection
  /** Color depth of the terminal. `none` also switches to the monochrome theme. */
  readonly color: ColorDepth
  /**
   * SGR mouse reporting (1000 + 1006): the wheel scrolls, clicks focus, select and press. On by default (`tui.mouse`);
   * the terminal's own selection then needs a modifier (shift+drag in most terminals). Turned off again on exit.
   */
  readonly mouse?: boolean
  /**
   * Raw stdin chunks, read by `mao tui`'s entry points (`processInput`). Tests and embedders leave it out and feed the
   * `Terminal` service instead; the raw path is what parses kitty, modifyOtherKeys and legacy key sequences.
   */
  readonly input?: Stream.Stream<string>
  readonly theme?: Theme
  /** Every frame drawn, with the model it shows and the bytes written (tests, recordings, startup measurement). */
  readonly onFrame?: (frame: Frame, model: Model, bytes: string) => Effect.Effect<void>
  /**
   * Every message the loop queues, with where it came from: `input` for what the user did (keys, pastes, clicks, a
   * resize, the input closing), `generated` for what an operation or a subscription answered. A recording writes the
   * two as different records (`ui-input` against `witness`), so a replay injects the first and checks the second
   * instead of dispatching an answer twice (`@maocode/replay`).
   */
  readonly onMessage?: (msg: Msg, origin: 'input' | 'generated') => Effect.Effect<void>
  /** Called after the OSC 52 bytes for a copied selection were written (tests, recordings). */
  readonly onCopy?: (text: string) => Effect.Effect<void>
}

/**
 * The full-screen TUI: an Elm-style loop over `effect/Terminal`. Input, resizes, kernel answers and subscription events
 * are messages; `Update.apply` (pure) turns each batch into a model and commands; `view` (pure) draws the model into a cell
 * grid; `Paint.frame` writes only the cells that changed since the last frame. Every read and write is a kernel operation
 * through `connection`, so the same TUI drives a local runtime or a remote server.
 */
export const runTui = (options: TuiOptions): Effect.Effect<void, never, Terminal.Terminal> =>
  Effect.scoped(
    Effect.gen(function* () {
      const terminal = yield* Terminal.Terminal
      const connection = options.connection
      const mouse = options.mouse ?? true
      const theme = options.theme ?? (options.color === 'none' ? monoTheme : themeFor({ scheme: 'dark', depth: options.color }))
      // Bounded: a flood of deltas makes producers wait for the loop (which drains everything per frame) instead of growing memory.
      const inbox = yield* Queue.bounded<Msg>(4096)
      /** Queues one message, reporting its origin first so a recording writes it ahead of what it triggers. */
      const offer = (origin: 'input' | 'generated') => (msg: Msg) =>
        options.onMessage === undefined
          ? Effect.asVoid(Queue.offer(inbox, msg))
          : Effect.andThen(options.onMessage(msg, origin), Effect.asVoid(Queue.offer(inbox, msg)))
      const emit = offer('generated')
      const emitUser = offer('input')

      const columns = yield* terminal.columns
      const rows = yield* terminal.rows
      let model = TuiModel.initial({ width: columns > 0 ? columns : 80, height: rows > 0 ? rows : 24, channel: connection.channel })

      yield* Effect.acquireRelease(terminal.display(Paint.enter({ mouse })).pipe(Effect.ignore), () =>
        terminal.display(Paint.exit({ mouse })).pipe(Effect.ignore),
      )

      if (options.input !== undefined) {
        const decodeRaw = makeRawDecoder()
        yield* options.input.pipe(
          Stream.runForEach(chunk => Effect.forEach(decodeRaw.push(chunk), event => emitUser({ _tag: 'Input', event }), { discard: true })),
          Effect.andThen(emitUser({ _tag: 'InputEnded' })),
          Effect.forkScoped,
        )
      } else {
        const decode = makeInputDecoder()
        const input = yield* terminal.readInput
        yield* Stream.fromQueue(input).pipe(
          Stream.runForEach(entry => Effect.forEach(decode(entry), event => emitUser({ _tag: 'Input', event }), { discard: true })),
          Effect.andThen(emitUser({ _tag: 'InputEnded' })),
          Effect.forkScoped,
        )
      }
      const sizes = yield* terminal.size
      yield* Stream.fromQueue(sizes).pipe(
        Stream.runForEach(size => (size.columns > 0 && size.rows > 0 ? emitUser({ _tag: 'Resized', width: size.columns, height: size.rows }) : Effect.void)),
        Effect.forkScoped,
      )

      const running = new Map<string, Fiber.Fiber<void>>()
      const reconcile = (subscriptionStream: typeof Commands.subscriptionStream) =>
        Effect.gen(function* () {
          const wanted = TuiModel.subscriptions(model)
          const keys = new Set(wanted.map(subscription => subscription.key))
          const stale = [...running].filter(([key]) => !keys.has(key))
          for (const [key] of stale) running.delete(key)
          yield* Effect.forEach(stale, ([, fiber]) => Fiber.interrupt(fiber), { concurrency: 'unbounded', discard: true })
          const fresh = wanted.filter(subscription => !running.has(subscription.key))
          const forked = yield* Effect.forEach(fresh, subscription => Effect.forkScoped(Stream.runForEach(subscriptionStream(connection, subscription), emit)))
          fresh.forEach((subscription, index) => {
            const fiber = forked[index]
            if (fiber !== undefined) running.set(subscription.key, fiber)
          })
        })

      let previous: Screen | undefined
      let hits: ReadonlyArray<Hit> = []
      let previousCursor: Cursor = null
      let pendingCopy: Copy | undefined
      const render = () =>
        Effect.gen(function* () {
          const frame = view(model, theme)
          const bytes = Paint.frame({ previous, next: frame.screen, depth: options.color, cursor: frame.cursor, previousCursor })
          if (bytes !== '') yield* terminal.display(bytes).pipe(Effect.ignore)
          previous = frame.screen
          hits = frame.hits
          previousCursor = frame.cursor
          return { frame, bytes }
        })
      const draw = () =>
        Effect.gen(function* () {
          const drawn = yield* render()
          if (pendingCopy !== undefined) {
            const timeline = Layout.of(model).timeline
            const text = Selection.copied(drawn.frame.screen, pendingCopy, {
              x: timeline.x + 1,
              y: timeline.y + 1,
              width: timeline.width - 2,
              height: timeline.height - 2,
            })
            pendingCopy = undefined
            if (text !== '') {
              yield* terminal.display(Paint.copy(text)).pipe(Effect.ignore)
              if (options.onCopy !== undefined) yield* options.onCopy(text)
            }
          }
          if (options.onFrame !== undefined) yield* options.onFrame(drawn.frame, model, drawn.bytes)
        })

      yield* draw()
      // The kernel contracts and the transport load after the first frame: drawing never waits for them.
      const commands = yield* Effect.promise(() => import('./app/commands.ts'))
      const runCommand = commands.runCommand
      const subscriptionStream = commands.subscriptionStream
      yield* Effect.forkScoped(runCommand(connection, { _tag: 'Connect' }, emit))

      while (!model.quit) {
        const batch = yield* Queue.takeAll(inbox)
        for (const msg of batch) {
          // A resize can reflow what the terminal shows: repaint everything instead of trusting the last frame.
          if (msg._tag === 'Resized') previous = undefined
          const next = step(model, msg, hits)
          model = next.model
          if (next.copy !== undefined) pendingCopy = next.copy
          for (const command of next.commands) yield* Effect.forkScoped(runCommand(connection, command, emit))
        }
        if (model.quit) break
        yield* reconcile(subscriptionStream)
        yield* draw()
      }
    }),
  )
