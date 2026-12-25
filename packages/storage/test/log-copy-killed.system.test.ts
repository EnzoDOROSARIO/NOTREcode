import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Context, Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { SqlitePlatform } from '../src/platform-sqlite.ts'

const fixture = new URL('./fixtures/log-copy-writer.ts', import.meta.url).pathname
const stoppedFixture = new URL('./fixtures/log-copy-stopped.ts', import.meta.url).pathname

/** Kills a writer after `rows` rows its thread copied the log beside, and answers the last id it said was stored. */
const writeAndKill = (filename: string, rows: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const writer = yield* spawner.spawn(ChildProcess.make(process.execPath, [fixture, filename], { stdin: 'ignore', stderr: 'inherit', killSignal: 'SIGKILL' }))
    const said = yield* writer.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter(line => line.endsWith(' thread')),
      Stream.take(rows),
      Stream.runCollect,
    )
    yield* writer.kill({ killSignal: 'SIGKILL' })

    return Number(said.at(-1)?.split(' ')[0])
  }).pipe(Effect.scoped)

describe('a server whose thread copies the log all the time', () => {
  // Eight processes one after another. Whether a kill fell inside a copy is not known, only that copies never paused.
  it.live(
    'killed, leaves a sound file with every row it said was stored, for the next server to go on with',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-log-killed-' }), 'store.sqlite')
        for (const rows of [40, 61, 83, 107, 131, 157, 181, 211]) {
          const last = yield* writeAndKill(filename, rows)
          yield* Effect.gen(function* () {
            const sql = Context.get(yield* Layer.build(SqlitePlatform.node({ filename, readonly: true })), SqlClient.SqlClient)
            assert.deepStrictEqual(yield* sql`PRAGMA quick_check`, [{ quick_check: 'ok' }])
            assert.deepStrictEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: 'ok' }])
            assert.deepStrictEqual(yield* sql`SELECT count(*) AS rows FROM counter WHERE id <= ${last}`, [{ rows: last }])
          }).pipe(Effect.scoped)
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live('goes on with its thread after the whole process was stopped for longer than the thread may be silent', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-log-stopped-' }), 'store.sqlite')
      const server = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [stoppedFixture, filename], { stdin: 'ignore', stderr: 'inherit', killSignal: 'SIGKILL' }),
      )
      const lines = yield* Stream.toPull(server.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.rechunk(1)))
      while ((yield* lines)[0] !== 'thread') {}
      yield* Effect.sync(() => process.kill(server.pid, 'SIGSTOP'))
      // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the stop has to outlast the 350 ms the fixture allows its thread, and a stopped process signals nothing
      yield* Effect.sleep('1200 millis')
      yield* Effect.sync(() => process.kill(server.pid, 'SIGCONT'))
      // Twenty lines of 50 ms: longer than both waits, so a thread given up shows.
      const after = yield* Effect.replicateEffect(lines, 20)
      assert.deepStrictEqual([...new Set(after.map(([line]) => line))], ['thread'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
