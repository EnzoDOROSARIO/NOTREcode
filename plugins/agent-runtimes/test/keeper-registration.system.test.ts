import { assert, describe } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { claudeCodeProtocol } from '../src/index.ts'
import { KeeperClient } from '../src/keeper/client.ts'
import { runExternalProcess, type StartedCli } from '../src/process.ts'
import { gone, live, scratch, spawns } from './harness.ts'

/**
 * The runtime keeps each started CLI's `kill` by run until the turn unregisters it. A kept turn's `kill` closes over the
 * turn's keeper options, and through `authorize` over the whole thread history the turn loaded: a registration that
 * outlived its turn pinned 72 MB per turn of a 26k-message thread in a live server (2026-12-18, serve 45993).
 */
describe('a kept turn unregisters its CLI', () => {
  live(
    'the registration a kept turn made is gone once the turn ended',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const dirs = yield* scratch
        const registered = new Map<string, StartedCli>()
        const ran = yield* runExternalProcess(spawner, {
          binary: process.execPath,
          extraArgs: [dirs.fakeCli],
          cwd: dirs.workspace,
          environment: {},
          protocol: claudeCodeProtocol,
          prompt: 'read the readme',
          sessionId: null,
          model: null,
          exportDir: null,
          approvalMode: 'ask',
          register: started => void registered.set('kept-registration', started),
          unregister: () => void registered.delete('kept-registration'),
          onEvents: () => Effect.void,
          keeper: { home: dirs.workspace, runId: 'kept-registration', account: null, cleanup: [], attachTimeoutMs: 10_000, authorize: Effect.void },
        })
        assert.strictEqual(ran.exitCode, 0, `the CLI exited ${ran.exitCode}: ${ran.stderr}`)
        assert.deepStrictEqual([...registered.keys()], [], 'the ended turn still holds its CLI registration')

        // The turn's caller tells its keeper to go once the turn is stored: here that is this test.
        const kept = { home: dirs.workspace, runId: 'kept-registration' }
        const keeper = Option.getOrThrow(yield* KeeperClient.find(kept))
        yield* KeeperClient.finish(kept)
        yield* gone(keeper.pid)
      }),
    spawns(2),
  )
})
