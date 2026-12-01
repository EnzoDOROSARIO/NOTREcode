import { assert, describe, it } from '@effect/vitest'
import type { Notice } from '@maocode/kernel'
import { ConfigProvider, Deferred, Effect, Fiber, FileSystem, Layer, Path, Ref, Stdio, Stream } from 'effect'
import { noticeSink } from '../src/notices.ts'
import { bufferedOutput } from '../src/output.ts'
import { CliSettings, settingsFromArgs } from '../src/settings.ts'

/**
 * One notice id, two raises in flight: one line. `noticeSink.raise` remembers what it printed in a `Ref` and what the
 * installation printed in `notices.json`, and the two checks and the claim used to be three separate steps — so a pair
 * of raises that interleaved between them both printed. The gate below is what makes the interleaving deterministic:
 * the first `readFileString` parks inside `entered` until the second raise has finished, which is exactly the window
 * the fix has to close.
 */

/** A `notices.json` reader that parks on its first call, so a second raise runs while the first holds the disk read. */
const parkingReader = () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0)
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const readFileString = (options: { readonly body: string }) =>
      Effect.gen(function* () {
        const index = yield* Ref.getAndUpdate(calls, current => current + 1)
        if (index === 0) {
          yield* Deferred.succeed(entered, undefined)
          yield* Deferred.await(release)
        }
        return options.body
      })
    return { entered, release, readFileString }
  })

/** The sink with a scratch home and a terminal on stdout: nothing else about the process is real. */
const sinkLayer = (options: { readonly readFileString: (path: string) => Effect.Effect<string, never>; readonly args?: ReadonlyArray<string> }) =>
  Layer.mergeAll(
    FileSystem.layerNoop({ readFileString: options.readFileString, writeFileString: () => Effect.void }),
    Path.layer,
    Stdio.layerTest({ stdin: Stream.empty, stdoutIsTerminal: Effect.succeed(true) }),
    Layer.succeed(CliSettings, settingsFromArgs(options.args ?? [], { stdoutIsTerminal: true, noColor: true, dumbTerminal: false })),
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: '/scratch-home', MAOCODE_HOME: '/scratch-home' } })),
  )

const notice: Notice = { id: 'n1', line: 'notice one' }

describe('a notice raised twice at once', () => {
  it.effect('two concurrent raises of one id print one status line', () =>
    Effect.gen(function* () {
      const buffered = yield* bufferedOutput
      const reader = yield* parkingReader()
      const layer = Layer.mergeAll(buffered.layer, sinkLayer({ readFileString: () => reader.readFileString({ body: '' }) }))

      yield* Effect.gen(function* () {
        const sink = yield* noticeSink
        const first = yield* Effect.forkChild(sink.raise(notice), { startImmediately: true })
        yield* Deferred.await(reader.entered)
        // The second raise runs to completion while the first is still parked on `notices.json`.
        yield* sink.raise(notice)
        yield* Deferred.succeed(reader.release, undefined)
        yield* Fiber.join(first)
      }).pipe(Effect.provide(layer))

      assert.strictEqual(yield* buffered.stderr, 'notice one\n', 'one id is one line, however many raises race')
    }),
  )
})
