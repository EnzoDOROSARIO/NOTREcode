import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, FileSystem, Path } from 'effect'
import { cliInstalled } from '../src/cli-installed.ts'

/**
 * Owner round 35 (image 13): `@` offered vibe, pi, opencode and copilot on a machine that has none of them. A CLI agent is
 * listed as available only when its binary is there: on `PATH` (a scratch directory is the whole `PATH` here, so the host's
 * own installs decide nothing) or at the absolute path it was configured with.
 */
describe('cliInstalled', () => {
  it.effect('answers from PATH for a bare name and from the file for an absolute path', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-cli-installed-' })
      yield* fs.writeFileString(path.join(bin, 'vibe'), '#!/bin/sh\n')
      yield* fs.chmod(path.join(bin, 'vibe'), 0o755)
      const installed = cliInstalled({ fs, path })
      const onScratchPath = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provide(effect, ConfigProvider.layer(ConfigProvider.fromUnknown({ PATH: bin })))
      assert.isTrue(yield* onScratchPath(installed('vibe')))
      assert.isFalse(yield* onScratchPath(installed('copilot')))
      assert.isTrue(yield* installed(path.join(bin, 'vibe')))
      assert.isFalse(yield* installed(path.join(bin, 'pi')))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
