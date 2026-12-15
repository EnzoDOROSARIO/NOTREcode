import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, Layer, PlatformError, Ref, Sink, Stdio, Stream } from 'effect'
import { bufferedOutput, Output, render, renderElement, sinkRenderContext, stdioOutput } from '../src/output.ts'
import { CliSettings, settingsFromArgs, type SettingsEnvironment } from '../src/settings.ts'

const failingStdout = (cause: unknown) =>
  Stdio.layerTest({
    stdout: () => Sink.fail(PlatformError.systemError({ _tag: 'Unknown', module: 'Stdio', method: 'stdout', cause })),
  })

const writeLine = (cause: unknown) =>
  Effect.exit(Effect.flatMap(Output, out => out.line('row')).pipe(Effect.provide(stdioOutput), Effect.provide(failingStdout(cause))))

/** What an ordinary pipe is: no terminal, no `NO_COLOR`, `TERM` set to something. */
const piped: SettingsEnvironment = { stdoutIsTerminal: false, noColor: false, dumbTerminal: false }

/**
 * One result written through the shared decision, with the two channels collected apart: the settings come from the real
 * argv reader, so a test reads what `notre <command> --quiet` reads.
 */
const rendered = (args: ReadonlyArray<string>, result: Effect.Effect<void, never, Output>) =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    const settings = settingsFromArgs(args, piped)
    const exit = yield* Effect.exit(result.pipe(Effect.provide(buffered.layer), Effect.provideService(CliSettings, settings)))

    assert.isTrue(Exit.isSuccess(exit))
    return { stdout: yield* buffered.stdout, stderr: yield* buffered.stderr, text: yield* buffered.text }
  })

const rows = [{ id: 1 }, { id: 2 }] as const

/** A streamed result: one element per row, its human line written as the command writes it. */
const streamed = (args: ReadonlyArray<string>) =>
  rendered(
    args,
    Effect.forEach(
      rows,
      row =>
        renderElement(
          row,
          Effect.flatMap(Output, out => out.line(`row ${row.id}`)),
        ),
      { discard: true },
    ),
  )

/** A unary result: the operation's output pretty-printed for a person, and bare under `--json`. */
const unary = (args: ReadonlyArray<string>) =>
  rendered(
    args,
    render(
      { id: 1, status: 'ok' },
      Effect.flatMap(Output, out => out.line('1 ok')),
    ),
  )

/** A Stdio whose two sinks collect what was written there, so a test reads stdout and stderr apart. */
const captureStdio = (terminals: { readonly stdout: boolean; readonly stderr: boolean }) =>
  Effect.gen(function* () {
    const out = yield* Ref.make('')
    const err = yield* Ref.make('')

    const collect = (sink: Ref.Ref<string>) => () =>
      Sink.make<string | Uint8Array>()(input =>
        Stream.runForEach(input, chunk => Ref.update(sink, text => text + (typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)))),
      )
    const layer = Stdio.layerTest({
      stdout: collect(out),
      stderr: collect(err),
      stdoutIsTerminal: Effect.succeed(terminals.stdout),
      stderrIsTerminal: Effect.succeed(terminals.stderr),
    })
    return { layer, stdout: Ref.get(out), stderr: Ref.get(err) }
  })

describe('stdio output', () => {
  it.effect('a closed reader (EPIPE) ends the command quietly, as an interruption, not a defect with a stack trace', () =>
    Effect.gen(function* () {
      // Dogfooding ([verification/README.md](../../../verification/README.md#dogfooding-a-pass)): `notre backlog get <id> | head -3` printed "error: PlatformError: Unknown: Stdio.stdout".
      const exit = yield* writeLine(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
    }),
  )

  it.effect('any other write failure stays a defect', () =>
    Effect.gen(function* () {
      const exit = yield* writeLine(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
    }),
  )
})

describe('render context', () => {
  it.effect('the sink reports stdout and stderr independently, so a piped result keeps a terminal diagnostics channel', () =>
    Effect.gen(function* () {
      const captured = yield* captureStdio({ stdout: false, stderr: true })
      const context = yield* sinkRenderContext.pipe(Effect.provide(captured.layer))
      assert.deepStrictEqual(context, { stdoutIsTerminal: false, stderrIsTerminal: true })
      // A result piped into `head` still shows progress, an approval or a hint: those are diagnostics, never the result.
      yield* Effect.gen(function* () {
        const out = yield* Output
        yield* out.line('the result')
        yield* out.status('the progress')
      }).pipe(Effect.provide(stdioOutput.pipe(Layer.provide(captured.layer))))
      assert.strictEqual(yield* captured.stdout, 'the result\n')
      assert.strictEqual(yield* captured.stderr, 'the progress\n')
    }),
  )

  it.effect('colour follows stdout alone, and width stays 0 when nothing measured one', () =>
    Effect.sync(() => {
      // A redirected result is a pipe: nothing may carry ANSI into a file, even beside a real terminal stderr.
      const redirected = settingsFromArgs([], { stdoutIsTerminal: false, stderrIsTerminal: true, noColor: false, dumbTerminal: false })
      assert.isFalse(redirected.color)
      assert.strictEqual(redirected.stdoutIsTerminal, false)
      assert.strictEqual(redirected.stderrIsTerminal, true)
      assert.strictEqual(redirected.width, 0)
      // A terminal that reported its columns hands them over; `NO_COLOR` still wins over the terminal.
      const measured = settingsFromArgs([], { stdoutIsTerminal: true, noColor: true, dumbTerminal: false, columns: 100 })
      assert.strictEqual(measured.width, 100)
      assert.strictEqual(measured.stdoutIsTerminal, true)
      assert.strictEqual(measured.stderrIsTerminal, true, 'a terminal stdout defaults the stderr answer to itself')
      assert.isFalse(measured.color)
    }),
  )
})

describe('output mode', () => {
  it.effect('--quiet keeps a streamed element out of stdout: quiet hides human success, and a stream is a result', () =>
    Effect.gen(function* () {
      const quiet = yield* streamed(['--quiet'])
      assert.strictEqual(quiet.text, '')
    }),
  )

  it.effect('--json wins over --quiet and prints the same one object per line either way', () =>
    Effect.gen(function* () {
      const json = yield* streamed(['--json'])
      const both = yield* streamed(['--json', '--quiet'])
      assert.strictEqual(json.text, '{"id":1}\n{"id":2}\n')
      assert.strictEqual(both.text, json.text)
      assert.strictEqual(both.stderr, '')
    }),
  )

  it.effect('a unary result follows the same rule: bare JSON is data, quiet only hides the human rendering', () =>
    Effect.gen(function* () {
      const human = yield* unary([])
      assert.strictEqual(human.stdout, '1 ok\n')
      const quiet = yield* unary(['--quiet'])
      assert.strictEqual(quiet.text, '')
      const json = yield* unary(['--json'])
      const both = yield* unary(['--json', '--quiet'])
      assert.deepStrictEqual(JSON.parse(json.stdout), { id: 1, status: 'ok' })
      assert.strictEqual(both.stdout, json.stdout)
    }),
  )

  it.effect('a raw write and a typed failure are never suppressed: quiet is about human success only', () =>
    Effect.gen(function* () {
      const settings = settingsFromArgs(['--quiet'], piped)
      assert.isTrue(settings.quiet)
      const buffered = yield* bufferedOutput
      yield* Effect.flatMap(Output, out => Effect.andThen(out.write('chunk'), out.status('an error and its hint'))).pipe(
        Effect.provide(buffered.layer),
        Effect.provideService(CliSettings, settings),
      )
      assert.strictEqual(yield* buffered.stdout, 'chunk')
      assert.strictEqual(yield* buffered.stderr, 'an error and its hint\n')
    }),
  )
})
