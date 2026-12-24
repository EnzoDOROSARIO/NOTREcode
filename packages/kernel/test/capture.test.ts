import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { captureProcess } from '../src/bounded-output.ts'

const node = (script: string) => ({ command: 'node', args: ['-e', script] })

describe('captureProcess, the one process runner', () => {
  it.live('keeps both streams and the exit code of a command that finishes', () =>
    Effect.gen(function* () {
      const run = yield* captureProcess({
        ...node('process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'),
        timeout: '10 seconds',
        maxBytes: 1024,
      })
      assert.deepStrictEqual(run, { exitCode: 3, stdout: 'out', stderr: 'err', truncated: false, timedOut: false })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('cuts 2 MB of output at maxBytes and says so', () =>
    Effect.gen(function* () {
      const run = yield* captureProcess({ ...node('process.stdout.write("x".repeat(2 * 1024 * 1024) + "END")'), timeout: '10 seconds', maxBytes: 4096 })
      assert.isTrue(run.truncated)
      assert.isTrue(run.stdout.startsWith('… ('))
      assert.isTrue(run.stdout.endsWith('END'))
      assert.isAtMost(run.stdout.length, 4096 + 64)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('kills a child that ignores SIGTERM once the timeout passes, and keeps what it printed', () =>
    Effect.gen(function* () {
      const run = yield* captureProcess({
        ...node('process.on("SIGTERM", () => {}); process.stdout.write("ready"); setInterval(() => {}, 1000)'),
        // Long enough for node to print `ready` on a loaded host; the kill escalates a second later.
        timeout: '2 seconds',
        maxBytes: 1024,
      })
      assert.deepStrictEqual(run, { exitCode: null, stdout: 'ready', stderr: '', truncated: false, timedOut: true })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('never kills a command that writes: past the timeout it answers and the command goes on', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = `${yield* fs.makeTempDirectoryScoped({ prefix: 'capture-writes-' })}/refs`
      const run = yield* captureProcess({
        command: 'sh',
        args: ['-c', 'sleep 0.6; printf done > "$1"', 'sh', file],
        timeout: '50 millis',
        maxBytes: 1024,
        writes: true,
      })
      assert.isTrue(run.timedOut)
      const written = fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
      const until = (tries: number): Effect.Effect<string> =>
        Effect.flatMap(written, text => (text === 'done' || tries === 0 ? Effect.succeed(text) : Effect.delay(until(tries - 1), '20 millis')))
      assert.strictEqual(yield* until(200), 'done')
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )

  it.live('fails with the platform error when nothing by that name exists', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(captureProcess({ command: 'no-such-program-r62', timeout: '5 seconds', maxBytes: 1024 }))
      assert.strictEqual(error._tag, 'PlatformError')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
