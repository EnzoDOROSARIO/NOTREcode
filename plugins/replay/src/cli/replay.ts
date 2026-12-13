import { cliKernel, CliVersion, defineCliCommand, failure, Output } from '@notrecode/cli-plugin'
import { tuiLoopHost } from '@notrecode/cli-plugin/tui'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Terminal from 'effect/Terminal'
import { startTuiRecording } from '../tui/recorder.ts'
import { tuiReplayOperations, tuiReplayProjectors } from '../tui/scene.ts'
import { openTuiReplay } from '../tui/viewer.ts'

/**
 * `notre replay`: the two surfaces a person needs to keep and share what happened. `record` runs the real TUI with the
 * session captured — every call, answer, input and frame — so the file opens later without this machine, this home or a
 * kernel. `play` opens that file in the TUI player: the recorded frames drawn full screen, with play/pause, step and jump,
 * and no connection at all. The TUI loop and its raw terminal are the CLI's (`TuiLoopHost`, `@notrecode/cli-plugin/tui`);
 * this plugin records through the loop's taps, folds the archive through the loop, and owns the file and what it may hold.
 *
 * A recording is scrubbed by the projectors in `../tui/scene.ts`: an operation's declared fields are written, everything
 * else is dropped and named as a gap, and a value that is not plain JSON is a gap rather than a redacted marker. A
 * `.notrereplay` is a data artifact, never executable, and nothing here can reach a network.
 */

const noFields = Schema.Struct({})
const Color = Schema.optionalKey(
  Schema.Literals(['auto', 'truecolor', '256', '16', 'none']).annotate({
    description: 'Color depth; auto reads NO_COLOR, COLORTERM and TERM (default: auto).',
  }),
)

/** This installation's home, so a recording without `--out` lands beside the rest of this machine's data. */
const homeOf = Effect.gen(function* () {
  const path = yield* Path.Path
  const explicit = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>())))
  if (explicit !== undefined && explicit !== '') return path.resolve(explicit)
  const home = Option.getOrUndefined(yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>())))

  return home === undefined || home === '' ? path.resolve('.notrecode') : path.join(home, '.notrecode')
})

/** One field a capture could not write, in terms safe to show: an operation name and a field path, never a value. */
const gapLine = (gap: { readonly operation: string; readonly field: string; readonly reason: string }) => `  gap ${gap.operation}.${gap.field}: ${gap.reason}`

/**
 * `notre replay record`: the real TUI, recorded. The session ends where the person ends it, and the archive is written
 * then — never mid-call, because the recorder waits for the loop to settle before it writes its footer.
 */
export const replayRecordCommand = defineCliCommand({
  args: noFields,
  flags: Schema.Struct({
    out: Schema.optionalKey(Schema.String.annotate({ description: 'The file to write (default: <home>/replays/<timestamp>.notrereplay).' })),
    color: Color,
    mouse: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Mouse reporting in the recorded session (default on).' })),
  }),
  run: ({ flags }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* tuiLoopHost
      const kernel = yield* cliKernel
      const target = flags.out ?? path.join(yield* homeOf, 'replays', `${new Date().toISOString().replace(/[:.]/gu, '-')}.notrereplay`)
      const file = path.resolve(target)
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* out.status(`recording this session to ${file}; quit with q or ctrl+c when the replay should end`)
      const color = yield* host.colorDepth(flags.color)
      const size = yield* host.withTerminal(
        Effect.gen(function* () {
          const terminal = yield* Terminal.Terminal
          const columns = yield* terminal.columns
          const rows = yield* terminal.rows

          return { columns: columns > 0 ? columns : 80, rows: rows > 0 ? rows : 24 }
        }),
      )
      const recording = yield* startTuiRecording({
        size,
        projectors: tuiReplayProjectors,
        producer: { name: 'notre tui', revision: yield* CliVersion },
      }).pipe(Effect.mapError(error => failure(`the recording could not start: ${error.message}`, error.hint)))
      yield* host.run({ kernel, color, mouse: flags.mouse ?? true, taps: recording })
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
      const gaps = yield* recording.gaps
      yield* fs.writeFileString(file, outcome.bytes)
      yield* out.line(file)
      yield* out.status(gaps.length === 0 ? 'every call recorded' : `${TextKit.plural({ count: gaps.length, one: 'gap' })}: the bytes say so`)
      yield* Effect.forEach(gaps, gap => out.line(gapLine(gap)), { discard: true })
      if (settled._tag === 'Failure') yield* out.status('the session may have stopped mid-call: play it and check the last frame')
    }),
})

/**
 * `notre replay play <file>`: the recording, not the machine. Every answer comes from the archive, so the frames are what
 * the session drew, at the depth this terminal has; the player never opens a connection, so the command boots nothing.
 */
export const replayPlayCommand = defineCliCommand({
  args: Schema.Struct({
    file: Schema.String.annotate({ description: 'A `.notrereplay` written by `notre replay record`.' }),
  }),
  flags: Schema.Struct({
    color: Color,
    frameMs: Schema.optionalKey(Schema.Int.annotate({ description: 'How long one frame stays while playing, in milliseconds (default 500).' })),
  }),
  prepare: () => Effect.succeed({ boot: 'none' as const, value: undefined }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.resolve(args.file)
      if (!(yield* fs.exists(file)))
        return yield* failure(
          `${args.file} does not exist`,
          'Record one with `notre replay record`, or ask for the `.notrereplay` a bug report attached.',
          'not_found',
        )
      const archive = yield* fs
        .readFileString(file)
        .pipe(
          Effect.mapError(() => failure(`could not read ${args.file}`, 'Check the path and its permissions, then run `notre replay play` again.', 'not_found')),
        )
      const name = path.basename(file)
      const host = yield* tuiLoopHost
      const loop = yield* host.loop
      const color = yield* host.colorDepth(flags.color)
      yield* out.status(`${name}: space play/pause, ← → step, home/end first/last, q quit`)
      const player = { archive, name, loop, color, operations: tuiReplayOperations }
      const played = yield* host.withTerminal(openTuiReplay(flags.frameMs === undefined ? player : { ...player, frameMillis: flags.frameMs })).pipe(
        Effect.catchTags({
          TuiReplayDivergence: error =>
            Effect.fail(failure(`${name} diverged at ${error.operation} ${error.path}: expected ${error.expected}, got ${error.actual}`, error.hint)),
          ReplayMalformed: error => Effect.fail(failure(`${name} is not a readable recording: ${error.reason}`, error.hint)),
          ReplayUnsupported: error => Effect.fail(failure(`${name} needs a build that reads ${error.field} ${error.value}`, error.hint)),
        }),
      )
      yield* out.line(`${name}: ${TextKit.plural({ count: played.frames.length, one: 'frame' })} replayed offline`)
    }),
})
