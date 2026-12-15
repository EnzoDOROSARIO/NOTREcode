import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const windows = globalThis.process.platform === 'win32'

const Report = Schema.fromJsonString(
  Schema.Struct({ runtime: Schema.Literals(['node', 'bun']), output: Schema.String, exitCode: Schema.Number, pid: Schema.Number }),
)

/** Runs the fixture in `program`; a binding that hangs (node-pty under Bun never delivers a byte) fails at the deadline. */
const runSession = (program: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const fixture = yield* (yield* Path.Path).fromFileUrl(new URL('./fixtures/pty-session.ts', import.meta.url))
      const child = yield* spawner.spawn(ChildProcess.make(program, [fixture], { stdin: 'ignore', killSignal: 'SIGKILL' }))
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], {
        concurrency: 'unbounded',
      }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(15),
          orElse: () => Effect.die(new Error(`${program} ran no terminal session within 15 s: the pty binding hung`)),
        }),
      )
      const line = stdout.trim().split(/\r?\n/u).at(-1) ?? ''
      assert.isNotEmpty(line, `${program} printed no report: ${stderr}`)
      return yield* Schema.decodeUnknownEffect(Report)(line)
    }),
  )

const assertSession = (report: typeof Report.Type) => {
  assert.strictEqual(report.exitCode, 7, report.output)
  assert.include(report.output, '33 91', 'the size given at spawn')
  assert.include(report.output, 'got:hello', 'keys written after spawn reach the shell')
  // Windows: the resize reaches ConPTY, and Node reads the console size only when it next polls it.
  if (!windows) assert.include(report.output, '40 100', 'a resize after spawn reaches the shell')
  assert.include(report.output, 'both-tty', 'stdin and stdout are a terminal')
  // A ConPTY shell's pid is known only once its agent connects: the adapter waits for it, since 0 is no process to stop.
  assert.isAbove(report.pid, 0, 'the terminal names the process the supervisor stops')
}

describe('the pty adapter in each runtime notre ships on', () => {
  it.live('Node: a session through @lydell/node-pty', () =>
    Effect.gen(function* () {
      const report = yield* runSession('node')
      assert.strictEqual(report.runtime, 'node')
      assertSession(report)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  // The release binary is Bun: node-pty loads there but never delivers a byte (oven-sh/bun#25822), so this is the
  // runtime `processes start --terminal` runs in for every installed `notre`.
  // Bun opens a pseudo-terminal on macOS and Linux only: the Windows binary reports PtyUnavailable instead.
  it.live.skipIf(windows)('Bun: the same session, all of it delivered before the exit', context =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const bun = yield* spawner.string(ChildProcess.make('bun', ['--version'])).pipe(Effect.option)
      if (Option.isNone(bun)) return context.skip('environment: bun is not on PATH (install Bun 1.4+, or `nix run nixpkgs#bun -- …`)')
      const report = yield* runSession('bun')
      assert.strictEqual(report.runtime, 'bun')
      assertSession(report)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
