import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, Fiber, FileSystem, Layer, Path, Ref, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { logsCommand } from '../src/commands/logs.ts'
import { bufferedOutput, Output, type OutputShape } from '../src/output.ts'
import { scratch } from './harness.ts'

/**
 * `mao logs` (plans/activity-log.md chunk E): this home's shared server log, redacted and filtered, with `-f` following
 * what the daemon appends. The slot is one this test writes itself, so nothing is spawned and the clock is the test's
 * own: no sleeps, no wall-clock assertions.
 */

/** The slot directory a started daemon leaves: `slotPaths` derives the log file from `build` and `envKey`. */
const writeSlot = (home: string, lines: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(home, 'servers', 'source-abc-k')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(
      path.join(directory, 'server.json'),
      JSON.stringify({ schema: 2, pid: 4242, url: 'http://127.0.0.1:7331', build: 'source-abc', builtAt: null, envKey: 'k', startedAt: 1_700_000_000_000 }),
    )
    const file = path.join(directory, 'server.log')
    yield* fs.writeFileString(file, lines.join('\n'))
    return file
  })

/** The layer a `mao logs` run reads: the scratch home as this invocation's home, and an output sink the test keeps. */
const homeLayer = (options: { readonly home: string; readonly project: string }) =>
  Layer.mergeAll(
    NodeServices.layer,
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: options.home, MAOCODE_HOME: options.home, MAOCODE_PROJECT: options.project } })),
  )

const run = (options: { readonly home: string; readonly project: string; readonly lines?: number; readonly level?: string }) =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    const exit = yield* Effect.exit(
      logsCommand
        .logs({ process: undefined, lines: options.lines, follow: false, level: options.level, target: { _tag: 'Local' } })
        .pipe(Effect.provide(buffered.layer)),
    )
    return { exit, stdout: yield* buffered.stdout, stderr: yield* buffered.stderr }
  }).pipe(Effect.provide(homeLayer(options)))

const live = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | FileSystem.FileSystem | Path.Path>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

describe('mao logs: the shared server log', () => {
  live(
    'prints the tail redacted, including a secret-looking value the daemon wrote',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const file = yield* writeSlot(dirs.home, [
          'level=info boot: shared server starting',
          'level=warn retrying the plugin host',
          'level=error request failed with token sk-proj-AbCdEfGhIjKlMnOpQrStUv',
        ])
        const result = yield* run({ home: dirs.home, project: dirs.project })
        assert.isTrue(result.exit._tag === 'Success', 'a log file prints and exits 0')
        assert.include(result.stdout, '[REDACTED:api-key]', 'the key never reaches the terminal')
        assert.notInclude(result.stdout, 'sk-proj-AbCdEfGhIjKlMnOpQrStUv')
        assert.include(result.stdout, 'level=error request failed')
        assert.include(result.stderr, file, 'the header names the file it read')
      }),
    // Reading one scratch slot: a few file reads and no runtime boot.
    15_000,
  )

  live(
    'keeps only the lines at or above --level, and the last --lines lines',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* writeSlot(dirs.home, ['level=info one', 'level=error two', 'level=info three', 'no level at all'])
        const errors = yield* run({ home: dirs.home, project: dirs.project, level: 'error' })
        assert.strictEqual(errors.stdout.trim(), 'level=error two')
        const last = yield* run({ home: dirs.home, project: dirs.project, lines: 1 })
        assert.strictEqual(last.stdout.trim(), 'no level at all')
      }),
    15_000,
  )

  live(
    'with no shared server it names what to run instead and exits 0',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* run({ home: dirs.home, project: dirs.project })
        assert.isTrue(result.exit._tag === 'Success', 'nothing is broken: no server has started in this home yet')
        assert.include(result.stdout, 'No shared server')
        // The hint is a diagnostic line: it goes to stderr, so a script never reads it as the command's answer.
        assert.include(result.stderr, 'mao server status')
      }),
    15_000,
  )

  it.effect('follow prints what the daemon appends, once, on the test clock', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const dirs = yield* scratch
      const file = yield* writeSlot(dirs.home, ['level=info boot', 'level=info ready'])
      // The command's own output, collected in a Ref: the test signals on lines, never on a sleep.
      const lines = yield* Ref.make<ReadonlyArray<string>>([])
      const output: OutputShape = {
        write: text => Ref.update(lines, current => [...current, text]),
        line: text => Ref.update(lines, current => [...current, text ?? '']),
        status: text => Ref.update(lines, current => [...current, text ?? '']),
        diagnostic: text => Ref.update(lines, current => [...current, text]),
      }
      const printed = () => Ref.get(lines).pipe(Effect.map(written => written.join('\n')))
      // Scheduler turns and test-clock ticks until the follow loop printed what the step waits for: no wall-clock sleep.
      const settle = (done: (text: string) => boolean, left = 60): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (left === 0) return
          yield* Effect.yieldNow
          if (done(yield* printed())) return
          yield* TestClock.adjust(1000)
          return yield* settle(done, left - 1)
        })
      const fiber = yield* Effect.forkScoped(
        logsCommand
          .logs({ process: undefined, lines: 200, follow: true, intervalMs: 1000, target: { _tag: 'Local' } })
          .pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(Output, output),
                ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: dirs.home, MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project } })),
              ),
            ),
          ),
      )
      yield* settle(text => text.includes('level=info ready'))
      const before = yield* printed()
      assert.strictEqual(before.split('level=info ready').length - 1, 1, 'the tail that already existed prints once')
      // The daemon appends a complete line (a logfmt write ends in a newline): a poll prints exactly that line.
      yield* fs.writeFileString(file, 'level=info boot\nlevel=info ready\nlevel=error late failure\n')
      yield* settle(text => text.includes('late failure'))
      yield* settle(() => false, 5)
      const after = yield* printed()
      assert.strictEqual(after.split('level=error late failure').length - 1, 1, 'a followed line prints once, never twice')
      yield* Fiber.interrupt(fiber)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a remote target without a process name says why it cannot read another machine’s server log', () =>
    Effect.gen(function* () {
      const buffered = yield* bufferedOutput
      const error = yield* Effect.flip(
        logsCommand.logs({ process: undefined, follow: false, target: { _tag: 'Remote', url: 'http://127.0.0.1:1' } }).pipe(Effect.provide(buffered.layer)),
      )
      assert.strictEqual(error._tag, 'CliFailure')
      if (error._tag !== 'CliFailure') return
      assert.include(error.hint, 'mao logs <name> --remote')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
