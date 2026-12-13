import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * VISION 2.16: retired plugin versions are unloaded from memory. Isolated and other-language plugins lose their whole
 * process; a trusted in-process one cannot, because the language never unloads an ES module record. What notrecode
 * controls is everything it allocates per generation: the plugin's setup state, its contributions and its scopes.
 *
 * The child (`./fixtures/generation-collect/child.ts`) is the only process with `--expose-gc`: it hot-swaps one
 * in-process plugin 50 times while the kernel and the host stay live, then forces collections and reports which
 * generations a `FinalizationRegistry` saw collected. Only the generation serving now may survive.
 */

const child = new URL('./fixtures/generation-collect/child.ts', import.meta.url).pathname

const Report = Schema.Struct({
  swaps: Schema.Number,
  generation: Schema.Number,
  registered: Schema.Number,
  collected: Schema.Number,
  retained: Schema.Array(Schema.String),
})
const decodeReport = Schema.decodeUnknownSync(Schema.fromJsonString(Report))

/** A failed child still prints one JSON line: its reason and the next step, which the assertion reports. */
const Failure = Schema.Struct({ failed: Schema.String, hint: Schema.String })

const lastLine = (text: string) => text.trim().split('\n').at(-1) ?? ''

const swaps = 50

/** One child for the file: spawning Node and importing 50 module versions is the slow part. */
const run = Effect.scoped(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make(process.execPath, ['--expose-gc', child, '--swaps', String(swaps)], {
        extendEnv: true,
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
    const [stdout, stderr, code] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
      { concurrency: 3 },
    )

    return { stdout, stderr, code: Number(code) }
  }),
).pipe(Effect.provide(NodeServices.layer))

describe('retired plugin generations', () => {
  it.live(
    'a retired in-process generation is collectable while the kernel and the host stay live',
    () =>
      Effect.gen(function* () {
        const ran = yield* run
        const line = lastLine(ran.stdout)
        assert.strictEqual(ran.code, 0, `${ran.stdout}${ran.stderr}`)
        const failed = Schema.decodeUnknownOption(Failure)(line)
        assert.isTrue(failed._tag === 'None', failed._tag === 'Some' ? `${failed.value.failed} — ${failed.value.hint}` : ran.stdout)
        const report = decodeReport(line)

        // The swaps really were swaps: one generation and one token per edit, and the served version moved each time.
        assert.strictEqual(report.swaps, swaps)
        assert.strictEqual(report.registered, swaps, 'every swap allocated its setup state')
        assert.isAbove(report.generation, swaps, 'each swap built a new generation')

        // Everything the retired generations held is gone; the one serving now is what the live kernel keeps.
        assert.deepStrictEqual(
          report.retained,
          [`1.0.${swaps}`],
          `${report.retained.length} of ${report.registered} generations outlived their retirement; a holder in the plugin host or the kernel keeps each one alive`,
        )
      }),
    // 50 real hot reloads: a module import and a kernel generation build each, then forced collections.
    120_000,
  )
})
