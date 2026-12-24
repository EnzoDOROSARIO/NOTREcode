import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Duration, Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { CliRunners } from '../src/cli-runner.ts'

/** The probe's bounds: one line never exceeds 64 KiB (an exchange's answer may fill the stream) and one stream never keeps more than 1 MiB. */
const maxLineBytes = 64 * 1024
const maxCapturedBytes = 1024 * 1024

const fixture = new URL('./fixtures/endless-output.mjs', import.meta.url).pathname

const byteLength = (text: string) => new TextEncoder().encode(text).length

/** A real probe: a spawned `node` CLI through the same runner the plugin uses, with a bare kernel for its context. */
const probe = (options: { readonly mode: string; readonly timeout?: Duration.Input }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const kernel = yield* makeKernel([]).pipe(Effect.orDie)
      return yield* CliRunners.local(spawner)
        .run({ binary: process.execPath, args: [fixture, options.mode], environment: {}, timeout: options.timeout ?? '5 seconds' })
        .pipe(Effect.provideService(Kernel, kernel))
    }),
  ).pipe(Effect.provide(NodeServices.layer))

describe('a CLI probe bounds what it keeps', () => {
  it.live('cuts one endless line at 64 KiB instead of buffering all 8 MiB', () =>
    Effect.gen(function* () {
      const output = yield* probe({ mode: 'no-newline' })
      assert.strictEqual(output.stdout.length, 1, 'the 8 MiB line is kept as one cut line')
      assert.isAtMost(byteLength(output.stdout[0] ?? ''), maxLineBytes)
    }),
  )

  it.live('keeps at most 1 MiB across many long lines, not every line it reads', () =>
    Effect.gen(function* () {
      const output = yield* probe({ mode: 'lines' })
      assert.isAbove(output.stdout.length, 0)
      for (const line of output.stdout) assert.isAtMost(byteLength(line), maxLineBytes)
      const captured = output.stdout.reduce((total, line) => total + byteLength(line), 0)
      assert.isAtMost(captured, maxCapturedBytes)
    }),
  )

  // One login's usage reply is one line of 95,799 characters (2026-12-24): cut, it no longer parsed and read as no reply.
  it.live('keeps the one long line an exchange answers in', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const kernel = yield* makeKernel([]).pipe(Effect.orDie)
        const output = yield* CliRunners.local(spawner)
          .run({
            binary: process.execPath,
            args: [fixture, 'answer'],
            environment: {},
            stdin: ['{"id":1}'],
            done: line => line.endsWith('"}'),
            timeout: '8 seconds',
          })
          .pipe(Effect.provideService(Kernel, kernel))
        assert.isAbove(output.stdout[0]?.length ?? 0, 100_000)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('reads Content-Length messages when they arrive, with no newline between them', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const kernel = yield* makeKernel([]).pipe(Effect.orDie)
        const output = yield* CliRunners.local(spawner)
          .run({
            binary: process.execPath,
            args: [fixture, 'framed'],
            environment: {},
            framed: true,
            stdin: ['{"id":1}'],
            done: message => message.includes('"id":1'),
            timeout: '8 seconds',
          })
          .pipe(Effect.provideService(Kernel, kernel))
        assert.deepStrictEqual(output.stdout, ['{"method":"hello"}', '{"id":1,"name":"é"}'])
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  // The endless fixture is killed after the probe's bound, so this test's 10 s budget covers process start and the kill.
  it.live(
    'a CLI that writes forever with no newline ends at its timeout instead of growing the heap',
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(probe({ mode: 'endless', timeout: '200 millis' }))
        assert.strictEqual(error._tag, 'CliUnavailable')
        assert.strictEqual(error.timedOut, true)
        assert.include(error.message, 'did not answer')
      }),
    10_000,
  )
})
