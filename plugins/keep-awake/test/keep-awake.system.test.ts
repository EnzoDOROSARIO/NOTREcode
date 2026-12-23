import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runKind, runsPlugin, runsStart } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { keepAwakeStatus, systemKeepAwakePlugin } from '../src/index.ts'

/** `pmset -g assertions`: every sleep assertion the machine holds, with the process each one was created for. */
const assertions = Effect.scoped(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const spawned = yield* spawner.spawn(ChildProcess.make('pmset', ['-g', 'assertions'], { stdin: 'ignore' }))
    return yield* Stream.decodeText(spawned.stdout).pipe(Stream.mkString)
  }).pipe(Effect.catchTag('PlatformError', error => Effect.fail(new Error(`pmset -g assertions failed: ${error.message}`)))),
)

/**
 * Whether a caffeinate assertion waits for `pid`. `caffeinate -i -w <pid>` records the process it holds for, so this is
 * notrecode's own assertion and not another tool's: `Details: caffeinate asserting on behalf of Process ID <pid>`, and
 * `Created for PID: <pid>` on kernels that print the second line.
 */
const heldFor = (pid: number) =>
  Effect.map(assertions, text =>
    text.split('\n').some(line => line.includes(`asserting on behalf of Process ID ${String(pid)}`) || line.includes(`Created for PID: ${String(pid)}`)),
  )

/** Polls the OS until its assertions say `want`, bounded so a missing release fails instead of hanging. */
const awaitHeld = (options: { readonly pid: number; readonly want: boolean }) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 60; attempt++) {
      if ((yield* heldFor(options.pid)) === options.want) return
      // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- polling pmset, an OS state this process cannot be signalled about
      yield* Effect.sleep('250 millis')
    }
    const text = yield* assertions
    return yield* Effect.fail(
      new Error(
        `pmset never reported ${String(options.pid)} as ${options.want ? 'holding' : 'releasing'} a sleep assertion. caffeinate lines: ${text
          .split('\n')
          .filter(line => line.includes('caffeinate'))
          .join(' | ')}`,
      ),
    )
  })

/** A run kind that stays in flight between two deferreds: what the plugin must keep the machine awake for. */
const gateKind = (gate: { readonly started: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }) =>
  definePlugin({
    id: 'keep-awake-gate',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: 'keep-awake.gate',
        description: 'Stays in flight until its release, so the keep-awake assertion is observable.',
        input: Schema.Struct({}),
        output: Schema.Struct({}),
        startOperation: null,
        run: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(gate.started, undefined)
            yield* Deferred.await(gate.release)

            return {}
          }),
      }),
    ]),
  })

describe.skipIf(process.platform !== 'darwin')('keep-awake on this Mac', () => {
  it.live(
    'pmset lists notrecode’s assertion while a run is in flight and not after it ends',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'keep-awake-system-' })
        const started = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        // The journal's tables come from the plugin's own migrations, so the connection is built once and shared.
        const sql = yield* Layer.build(SqlitePlatform.node({ filename: path.join(home, 'runs.sqlite') }))
        const kernel = yield* makeKernel([runsPlugin(), gateKind({ started, release }), systemKeepAwakePlugin()], {}).pipe(Effect.provideContext(sql))

        // No assertion of ours before the work starts.
        yield* awaitHeld({ pid: host.pid, want: false })

        const running = yield* Effect.forkChild(kernel.invoke(runsStart, { kind: 'keep-awake.gate', input: {}, runId: 'keep-awake-system' }))
        // Either the run reaches its gate, or it settled early: a swallowed refusal would hang here instead of failing.
        yield* Effect.race(
          Deferred.await(started),
          Fiber.await(running).pipe(
            Effect.flatMap(exit =>
              Exit.isSuccess(exit) ? Effect.fail(new Error(`the run ended before its gate: ${JSON.stringify(exit.value)}`)) : Effect.failCause(exit.cause),
            ),
          ),
        )
        yield* awaitHeld({ pid: host.pid, want: true })

        const status = yield* kernel.invoke(keepAwakeStatus, {})
        assert.deepStrictEqual(
          status.holders.map(holder => holder.operation),
          ['runs.drive'],
          'the run driving here is what holds it',
        )

        yield* Deferred.succeed(release, undefined)
        yield* Fiber.join(running)
        yield* awaitHeld({ pid: host.pid, want: false })

        const after = yield* kernel.invoke(keepAwakeStatus, {})
        assert.strictEqual(after.inhibited, false)
        assert.deepStrictEqual(after.holders, [])
        assert.strictEqual(after.unavailable, null, 'the platform tool started')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
