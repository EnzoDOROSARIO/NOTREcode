import { assert, layer } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { emptyGrant, isolatedWorkspace } from './isolation.ts'
import { expectTag, platform } from './workspace.ts'

layer(platform, { excludeTestServices: true })('network refusal', it => {
  it.effect('a refused wrapper names the sysctl that lets it run', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-refused-' })
        const wrapper = path.join(root, 'unshare')
        yield* fs.copyFile(path.join(import.meta.dirname, '../../host/test/fixtures/fake-unshare.sh'), wrapper)
        yield* fs.chmod(wrapper, 0o755)
        const { host } = yield* isolatedWorkspace({
          id: 'refused-hint',
          grant: emptyGrant,
          isolation: { network: { denyWrapper: [wrapper, '--user', '--map-root-user', '--net'] } },
        })
        const outcome = yield* expectTag(yield* host.reload, 'Kept')
        assert.include(outcome.reason, 'cannot create a user namespace here')
        assert.include(outcome.reason, 'apparmor_restrict_unprivileged_userns')
      }),
    ),
  )
})
