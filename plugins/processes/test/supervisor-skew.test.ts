import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { processPaths, supervisorProtocol } from '../src/protocol.ts'
import { makeSupervisorClient } from '../src/supervisor/client.ts'

/**
 * A supervisor an older build started kept answering, and the client spawned a new one that could not take the lock,
 * then decoded the old one's answers: Terminal, Preview and every thread showed "could not decode the supervisor
 * answer … Run `processes.shutdown`" (dogfood 2026-12-05 d-web #1, d-phone #6). The client now says which build runs
 * and names the command that replaces it, without spawning a supervisor that cannot start.
 */
describe('a supervisor from another build', () => {
  it.live('is named with the command that replaces it, without spawning a second one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const home = yield* fs.makeTempDirectoryScoped()
      const paths = processPaths(path, home)
      yield* fs.makeDirectory(paths.root, { recursive: true })
      const older = { pid: host.pid, protocol: supervisorProtocol - 1, startedAt: 0, home }
      yield* fs.writeFileString(paths.registration, JSON.stringify(older))
      // An entry that exits at once: the old client spawned it and reported that it "did not answer".
      const client = yield* makeSupervisorClient({ home, spawnTimeoutMs: 2_000, command: { command: host.execPath, args: ['-e', ''] } })
      const failure = yield* Effect.flip(client.call({ op: 'list', input: {}, output: Schema.Unknown }))
      if (failure._tag !== 'SupervisorUnavailable') return assert.fail(`expected SupervisorUnavailable, got ${failure._tag}`)
      assert.include(failure.message, `protocol ${older.protocol}`)
      assert.include(failure.hint, 'notre processes shutdown')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
