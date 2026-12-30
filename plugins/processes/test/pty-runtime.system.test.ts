import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, Option, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const fixture = new URL('./fixtures/pty-session.ts', import.meta.url).pathname

const Report = Schema.fromJsonString(Schema.Struct({ runtime: Schema.Literals(['node', 'bun']), output: Schema.String, exitCode: Schema.Number }))

/** Runs the fixture in `program`; a binding that hangs (node-pty under Bun never delivers a byte) fails at the deadline. */
const runSession = (program: string, env: Readonly<Record<string, string>> = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make(program, [fixture], { stdin: 'ignore', killSignal: 'SIGKILL', env, extendEnv: true }))
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], {
        concurrency: 'unbounded',
      }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(15),
          orElse: () => Effect.die(new Error(`${program} ran no terminal session within 15 s: the pty binding hung`)),
        }),
      )
      const line = stdout.trim().split('\n').at(-1) ?? ''
      assert.isNotEmpty(line, `${program} printed no report: ${stderr}`)
      return yield* Schema.decodeUnknownEffect(Report)(line)
    }),
  )

const assertSession = (report: typeof Report.Type) => {
  assert.strictEqual(report.exitCode, 7, report.output)
  assert.include(report.output, '33 91', 'the size given at spawn')
  assert.include(report.output, 'got:hello', 'keys written after spawn reach the shell')
  assert.include(report.output, '40 100', 'a resize after spawn reaches the shell')
  assert.include(report.output, 'both-tty', 'stdin and stdout are a terminal')
}

describe('the pty adapter in each runtime notre ships on', () => {
  it.live('Node: a session through @lydell/node-pty', () =>
    Effect.gen(function* () {
      const report = yield* runSession('node')
      assert.strictEqual(report.runtime, 'node')
      assertSession(report)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a shell does not inherit the terminal app the server was started from, and still has TERM', () =>
    Effect.gen(function* () {
      const report = yield* runSession('node', {
        TERM_PROGRAM: 'Apple_Terminal',
        TERM_PROGRAM_VERSION: '470',
        TERM_SESSION_ID: 'w0t0p0:ABC',
      })
      assert.strictEqual(report.runtime, 'node')
      assert.include(report.output, 'env:xterm-256color|unset|unset|unset')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  // The release binary is Bun: node-pty loads there but never delivers a byte (oven-sh/bun#25822), so this is the
  // runtime `processes start --terminal` runs in for every installed `notre`.
  it.live('Bun: the same session, all of it delivered before the exit', context =>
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
