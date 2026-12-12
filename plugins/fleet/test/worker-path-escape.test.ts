import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, FileSystem, Option, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { makeWorkspaceWorker } from '../src/workspace-worker.ts'
import { platformLayer } from './cluster.ts'

const content = new TextEncoder().encode('escape')

/**
 * A staged workspace arrives as frames from a coordinator, so a manifest path is external data. One that leaves the
 * staged root must be refused with a reason and a hint the coordinator can print: a defect would kill the frame's fiber
 * instead, and the request would never be answered.
 */
describe('workspace worker manifest paths', () => {
  it.effect('refuses a chunk whose path leaves the staged root, with a hint instead of a defect', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const digest = yield* Digest.Digest
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-home-' })
      const worker = yield* makeWorkspaceWorker({ homeDirectory: home })
      const hash = yield* digest.digestHex(Digest.sha256, content)
      yield* worker.stageState({ workspaceId: 'escape', epoch: 1, manifest: [{ path: '../x', hash, size: content.length }] })
      const exit = yield* Effect.exit(worker.stageChunk({ workspaceId: 'escape', epoch: 1, index: 0, files: [{ path: '../x', hash, content }] }))
      assert.isTrue(Exit.isFailure(exit))
      if (!Exit.isFailure(exit)) return
      // The refused file wrote nothing, wherever it pointed: a failure, never a defect and never an interruption.
      assert.isFalse(Cause.hasDies(exit.cause))
      const failure = Exit.findErrorOption(exit)
      assert.isTrue(Option.isSome(failure))
      if (Option.isNone(failure)) return
      assert.strictEqual(failure.value._tag, 'WorkspaceRefusal')
      if (failure.value._tag !== 'WorkspaceRefusal') return
      assert.isTrue(failure.value.hint.length > 0)
      assert.isFalse(yield* fs.exists(`${home}/x`))
    }).pipe(Effect.provide(platformLayer)),
  )

  it.effect('writes a chunk that stays inside the staged root', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const digest = yield* Digest.Digest
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-home-' })
      const worker = yield* makeWorkspaceWorker({ homeDirectory: home })
      const hash = yield* digest.digestHex(Digest.sha256, content)
      yield* worker.stageState({ workspaceId: 'inside', epoch: 1, manifest: [{ path: 'src/a.ts', hash, size: content.length }] })
      yield* worker.stageChunk({ workspaceId: 'inside', epoch: 1, index: 0, files: [{ path: 'src/a.ts', hash, content }] })
      assert.strictEqual(yield* fs.readFileString(path.join(home, 'workspaces', 'inside', '1', 'root', 'src', 'a.ts')), 'escape')
    }).pipe(Effect.provide(platformLayer)),
  )
})
