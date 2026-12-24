import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Path } from 'effect'
import { restartRecord } from '../src/restart-record.ts'

const record = (pid: number, version: string) =>
  JSON.stringify({ schema: 3, pid, url: 'http://127.0.0.1:1', startedAt: 0, safe: false, safeHint: null, version })

describe('what a restart records', () => {
  /** 2026-12-24: the old server read its own record while the new one still booted, and logged a restart that changed nothing. */
  it.live('names the build of the server that took over, not the one that still stands in the record', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-restart-record-' })
      const file = path.join(home, 'servers', 'served.json')
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFileString(file, record(1, '0.0.3 (source aaaaaaaaaaaa)'))
      const looked = yield* Deferred.make<void>()
      const watched: FileSystem.FileSystem = {
        ...fs,
        readFileString: (...args) => Effect.ensuring(fs.readFileString(...args), args[0] === file ? Deferred.succeed(looked, undefined) : Effect.void),
      }
      const read = yield* Effect.forkChild(
        restartRecord.versionServedBy({ home, pid: 2, within: '1 hour' }).pipe(Effect.provideService(FileSystem.FileSystem, watched)),
      )
      // The old server's record is what it finds first; only then does the new server write its own.
      yield* Deferred.await(looked)
      yield* fs.writeFileString(file, record(2, '0.0.3 (source bbbbbbbbbbbb)'))
      assert.strictEqual(yield* Fiber.join(read), '0.0.3 (source bbbbbbbbbbbb)')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('says an agent ran the command, with its thread, and names no person', () =>
    Effect.gen(function* () {
      const host = yield* Host
      const as = (env: Readonly<Record<string, string>>) =>
        restartRecord.byThisCommand('notre serve --restart').pipe(Effect.provideService(Host, { ...host, env: Effect.succeed(env) }))
      assert.match(
        yield* as({ NOTRE_AGENT_ID: 'claude-code', NOTRE_THREAD_ID: 't-1' }),
        /^`notre serve --restart`, run in an agent's shell \(claude-code\), thread t-1, in \S+, pid \d+, started by \S.* \(pid \d+\)$/u,
      )
      assert.include(yield* as({ CLAUDECODE: '1' }), "run in an agent's shell, thread unknown")
      assert.include(yield* as({}), 'run in a shell no agent marked')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
