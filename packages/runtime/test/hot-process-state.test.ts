import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeModuleGraph } from '@notrecode/plugin-host'
import { Effect, FileSystem, Path } from 'effect'

/** What `@notrecode/agent-runtimes`' `keeper/turns.ts` exports as `KeeperTurns`, as far as this test calls it. */
interface KeeperTurns {
  readonly hold: (turn: { readonly keeperId: string; readonly runId: string }) => void
  readonly handOver: () => ReadonlyArray<string>
  readonly release: (turn: { readonly keeperId: string; readonly runId: string }) => void
}

const isKeeperTurns = (value: unknown): value is KeeperTurns =>
  typeof value === 'object' &&
  value !== null &&
  'hold' in value &&
  typeof value.hold === 'function' &&
  'handOver' in value &&
  typeof value.handOver === 'function' &&
  'release' in value &&
  typeof value.release === 'function'

describe('a built-in reloaded by notre serve keeps its process state', () => {
  it.live('a CLI turn followed before agent-runtimes reloads is still handed over by the reloaded copy', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.join(import.meta.dirname, '..', '..', '..', 'plugins', 'agent-runtimes')
      const file = path.join(root, 'src', 'keeper', 'turns.ts')
      const cacheDir = yield* fs.makeTempDirectoryScoped()
      // The graph `hot-plugins.ts` builds for a built-in package: its own files re-read, every bare import left to Node.
      const graph = yield* makeModuleGraph({ root, cacheDir, externalPackages: true })

      const before = (yield* graph.import(file))['KeeperTurns']
      assert.isTrue(isKeeperTurns(before))
      if (!isKeeperTurns(before)) return
      before.hold({ keeperId: 'keeper-hot-state', runId: 'run-hot-state' })

      yield* graph.invalidate
      const after = (yield* graph.import(file))['KeeperTurns']
      assert.isTrue(isKeeperTurns(after))
      if (!isKeeperTurns(after)) return
      assert.notStrictEqual(after, before, 'the reload imported a fresh copy of the module')
      assert.include(after.handOver(), 'run-hot-state', 'the takeover after the reload still detaches the turn from its keeper')
      // The table belongs to the process: another test file of this worker would see the turn.
      after.release({ keeperId: 'keeper-hot-state', runId: 'run-hot-state' })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
