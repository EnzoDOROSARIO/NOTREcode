import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { TypecheckState } from '../state.ts'

describe('typecheck build-state cache', () => {
  it('resolves its directory from the explicit override, then the XDG cache home, then HOME', () => {
    assert.strictEqual(TypecheckState.directoryOf({ NOTRECODE_TYPECHECK_STATE_DIR: '/state', XDG_CACHE_HOME: '/xdg', HOME: '/home/a' }), '/state')
    assert.strictEqual(TypecheckState.directoryOf({ XDG_CACHE_HOME: '/xdg', HOME: '/home/a' }), '/xdg/notrecode/typecheck-state')
    assert.strictEqual(TypecheckState.directoryOf({ HOME: '/home/a' }), '/home/a/.cache/notrecode/typecheck-state')
    assert.strictEqual(TypecheckState.directoryOf({}), undefined)
  })

  it.effect('mirrors a workspace buildinfo to the host cache and seeds a fresh workspace from it without overwriting an existing one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-typecheck-state-' })
        const first = path.join(root, 'first', 'node_modules', '.cache', 'notrecode-typecheck', 'scope.tsbuildinfo')
        const second = path.join(root, 'second', 'node_modules', '.cache', 'notrecode-typecheck', 'scope.tsbuildinfo')
        const cacheFile = path.join(root, 'state', 'scope.tsbuildinfo')
        yield* fs.makeDirectory(path.dirname(first), { recursive: true })
        yield* fs.writeFileString(first, '{"version":"first"}')
        assert.isFalse(yield* TypecheckState.save({ workspaceFile: path.join(root, 'missing.tsbuildinfo'), cacheFile }))
        assert.isTrue(yield* TypecheckState.save({ workspaceFile: first, cacheFile }))
        assert.isTrue(yield* TypecheckState.restore({ workspaceFile: second, cacheFile }))
        assert.strictEqual(yield* fs.readFileString(second), '{"version":"first"}')
        assert.isFalse(yield* TypecheckState.restore({ workspaceFile: second, cacheFile }), 'an existing workspace state is kept')
        yield* fs.writeFileString(second, '{"version":"second"}')
        assert.isFalse(yield* TypecheckState.restore({ workspaceFile: second, cacheFile }))
        assert.strictEqual(yield* fs.readFileString(second), '{"version":"second"}')
        const absent = path.join(root, 'absent', 'scope.tsbuildinfo')
        assert.isFalse(yield* TypecheckState.restore({ workspaceFile: absent, cacheFile: path.join(root, 'no-cache', 'scope.tsbuildinfo') }))
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
