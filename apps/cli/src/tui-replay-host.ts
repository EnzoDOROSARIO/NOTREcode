import { failure, type TuiReplayHostShape } from '@notrecode/cli-plugin'
import { localInvocation } from '@notrecode/runtime'
import type { ColorDepth } from '@notrecode/tui'
import { Config, Effect, Option } from 'effect'
import * as Terminal from 'effect/Terminal'
import { rawTerminal } from './raw-terminal.ts'

/**
 * The terminal half of `notre replay` (`@notrecode/replay-plugin`): the real TUI, recorded, and the TUI player. The plugin
 * owns the command, the file and what a recording may hold; this module owns the loop, the frames and the raw terminal,
 * which only the shell may reach. The TUI loads when a session records or plays, never when the CLI provides the host.
 */

const loadTui = Effect.promise(() => import('@notrecode/tui'))

/** The depth `--color` names, or the one `NO_COLOR`, `COLORTERM` and `TERM` give, read like `notre tui` does. */
const colorDepth = (options: {
  readonly flag: string | undefined
  readonly detect: (environment: Readonly<Record<string, string | undefined>>) => ColorDepth
}) => {
  const flag = options.flag
  if (flag === 'truecolor' || flag === '256' || flag === '16' || flag === 'none') return Effect.succeed<ColorDepth>(flag)
  const names = ['NO_COLOR', 'COLORTERM', 'TERM'] as const

  return Effect.forEach(names, name => Config.option(Config.String(name)).pipe(Effect.map(value => [name, Option.getOrUndefined(value)] as const))).pipe(
    Effect.map(values => options.detect(Object.fromEntries(values))),
    Effect.orElseSucceed(() => options.detect({})),
  )
}

const record: TuiReplayHostShape['record'] = options =>
  Effect.gen(function* () {
    const tui = yield* loadTui
    const color = yield* colorDepth({ flag: options.color, detect: tui.detectColorDepth })
    const terminal = yield* Terminal.Terminal
    const columns = yield* terminal.columns
    const rows = yield* terminal.rows
    const recording = yield* tui.startTuiRecording({
      size: { columns: columns > 0 ? columns : 80, rows: rows > 0 ? rows : 24 },
      projectors: options.projectors,
      producer: options.producer,
    })
    const participant = options.kernel.participant
    const project = options.kernel.project
    const connection = tui.kernelConnection({ kernel: options.kernel.kernel, participant, invocation: () => localInvocation({ participant, project }) })
    yield* tui.runTui({
      connection: recording.connection(connection),
      color,
      mouse: options.mouse,
      input: tui.processInput,
      onMessage: recording.onMessage,
      onFrame: (frame, model, bytes) => recording.onFrame(frame, model, bytes),
    })
    // A session that stopped between a message and the call it starts cannot be closed: the recorder reports it, and
    // the archive it writes carries that gap instead of pretending the last call has an answer.
    const settled = yield* recording.settled({ timeoutMs: 5_000 }).pipe(Effect.exit)
    const outcome = yield* recording.finish({ durationMillis: 0 })
    if (outcome.kind !== 'written')
      return yield* failure(
        `the recording could not be written: ${outcome.error.message}`,
        'Nothing was written. Run `notre replay record --out <file>` again and quit the TUI with q or ctrl+c.',
        'invalid_value',
      )

    return { archive: outcome.bytes, gaps: yield* recording.gaps, settled: settled._tag === 'Success' }
  }).pipe(
    Effect.catchTag('ReplayWriteFailed', error => Effect.fail(failure(`the recording could not start: ${error.message}`, error.hint))),
    Effect.provide(rawTerminal),
  )

const play: TuiReplayHostShape['play'] = options =>
  Effect.gen(function* () {
    const tui = yield* loadTui
    const color = yield* colorDepth({ flag: options.color, detect: tui.detectColorDepth })
    const player = { archive: options.archive, name: options.name, color, operations: options.operations }
    const viewer = yield* tui.openTuiReplay(options.frameMillis === undefined ? player : { ...player, frameMillis: options.frameMillis })

    return { frames: viewer.frames.length }
  }).pipe(
    Effect.catchTags({
      TuiReplayDivergence: error =>
        Effect.fail(failure(`${options.name} diverged at ${error.operation} ${error.path}: expected ${error.expected}, got ${error.actual}`, error.hint)),
      ReplayMalformed: error => Effect.fail(failure(`${options.name} is not a readable recording: ${error.reason}`, error.hint)),
      ReplayUnsupported: error => Effect.fail(failure(`${options.name} needs a build that reads ${error.field} ${error.value}`, error.hint)),
    }),
    Effect.provide(rawTerminal),
  )

export const tuiReplayHost: TuiReplayHostShape = { record, play }
