import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { startOwnedServe } from '@notrecode/serve-testing/owned-serve'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * A stopping server ends its work before it closes its database (2026-12-23: a stopped server kept driving the runs it
 * had recovered on a closed database, warned on each write and was killed 30 s later).
 *
 * The run is started over HTTP, so it records no project and only the serving server's own catch-up pass adopts it
 * (`serveHandoff.recoverUnclaimed`). Its first server is killed, the second one adopts it, and SIGTERM stops that one.
 */

/** A run that never ends by itself: it says when it is driven, and what a journal read answers while it is interrupted. */
const heldRun = (files: { readonly driven: string; readonly interrupted: string }) => `import { definePlugin } from '@notrecode/kernel/plugin'
import { invoke } from '@notrecode/kernel/kernel-service'
import { runKind } from '@notrecode/runs/authoring'
import { runsGet } from '@notrecode/runs/contracts'
import { Effect, FileSystem, Schema } from 'effect'
export default definePlugin({
  id: 'held-run',
  version: '1.0.0',
  setup: Effect.map(FileSystem.FileSystem, fs => [
    ...runKind({
      kind: 'fixture.held',
      description: 'Waits until it is interrupted.',
      input: Schema.Struct({}),
      output: Schema.Struct({}),
      run: () =>
        fs.writeFileString(${JSON.stringify(files.driven)}, '').pipe(
          Effect.orDie,
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            invoke(runsGet, { runId: 'held-1' }).pipe(
              Effect.map(run => run.state),
              Effect.catchCause(cause => Effect.succeed('the read failed: ' + String(cause))),
              Effect.flatMap(text => fs.writeFileString(${JSON.stringify(files.interrupted)}, text)),
              Effect.ignore,
            ),
          ),
        ),
    }),
  ]),
})
`

const eventually = <E, R>(fact: Effect.Effect<boolean, E, R>, what: string) =>
  fact.pipe(
    Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: done => done }),
    Effect.timeoutOption('60 seconds'),
    Effect.flatMap(Option.match({ onNone: () => Effect.die(new Error(`timed out waiting for ${what}`)), onSome: () => Effect.void })),
  )

describe('a server stopped while it drives a run it recovered', () => {
  it.live(
    'ends the run while the database is open, gives its lease up and exits by itself',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        // Inside the package, so the plugin file's bare imports resolve from this package's node_modules.
        const root = path.join(import.meta.dirname, '..', '.runtime', WallClock.randomId())
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
        const home = path.join(root, 'home')
        // A server refuses its installation home as the project.
        const project = path.join(root, 'project')
        yield* fs.makeDirectory(project, { recursive: true })
        const files = { driven: path.join(home, 'driven'), interrupted: path.join(home, 'interrupted') }
        yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
        yield* fs.writeFileString(path.join(home, 'plugins', 'held.plugin.ts'), heldRun(files))
        yield* fs.writeFileString(
          path.join(home, 'config.json'),
          // A short lease, so the second server need not wait for the killed one's.
          JSON.stringify({ plugins: { builtin: { runs: { config: { leaseMillis: 2_000, heartbeatMillis: 200 } } } } }),
        )
        const serve = startOwnedServe({
          bundle: path.join(import.meta.dirname, '..', 'src', 'main.ts'),
          home,
          cwd: project,
          env: { NOTRECODE_SHARED_SERVER: 'off', NOTRECODE_SERVE_EXIT_GRACE_MS: '15000' },
          args: ['--no-hot'],
        })
        const gone = (pid: number) =>
          eventually(
            Effect.map(host.isAlive(pid), alive => !alive),
            `pid ${String(pid)} to exit`,
          )

        const killed = yield* serve
        const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
        // The start answers once the run settles, which this one never does: the kill ends the request.
        yield* Effect.tryPromise(signal =>
          fetch(`${killed.url}/invoke/runs.start`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ kind: 'fixture.held', input: {}, runId: 'held-1' }),
            signal,
          }),
        ).pipe(Effect.ignore, Effect.forkScoped)
        yield* eventually(fs.exists(files.driven), 'the first server to drive the run')
        yield* host.signal({ pid: killed.pid, signal: 'SIGKILL' })
        yield* gone(killed.pid)
        yield* fs.remove(files.driven)

        const stopped = yield* serve
        yield* eventually(fs.exists(files.driven), 'the second server to adopt the run')
        yield* host.signal({ pid: stopped.pid, signal: 'SIGTERM' })
        yield* gone(stopped.pid)

        const said = yield* stopped.stderr
        const run = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          return yield* sql`SELECT owner, lease_until FROM runs WHERE run_id = 'held-1'`
        }).pipe(Effect.provide(SqlitePlatform.open({ filename: path.join(home, 'data', 'notrecode.sqlite') })))
        const interrupted = yield* fs.readFileString(files.interrupted).pipe(Effect.orElseSucceed(() => 'never interrupted'))
        assert.deepStrictEqual(
          { interrupted, run, forced: said.includes('forcing the exit') },
          { interrupted: 'running', run: [{ owner: null, lease_until: null }], forced: false },
          said.slice(-4_000),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two CLI servers from source, one after the other, and the killed one's lease to wait out.
    180_000,
  )
})
