import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { recordOutput, runCliIn, scratch } from './harness.ts'

describe('mao toolchain', () => {
  it.live(
    'requirements prints each floor and names the package.json field that raised one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.writeFileString(path.join(dirs.project, 'package.json'), JSON.stringify({ engines: { node: '>=99.1.0' }, packageManager: 'pnpm@^12' }))
        const text = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['toolchain', 'requirements'] })
        assert.isTrue(text.success, text.output)
        assert.include(text.stdout, 'node  99.1.0    required  raised by package.json engines.node')
        assert.match(text.stdout, /^git {3}\d+\.\d+\.\d+ +optional$/mu)
        assert.include(text.stdout, `floors raised in ${path.join(dirs.project, 'package.json')}`)
        assert.include(text.stdout, '! packageManager `pnpm@^12`: Write `packageManager` as `pnpm@x.y.z`')
        yield* recordOutput({
          name: 'toolchain-requirements',
          command: 'mao toolchain requirements',
          text: text.stdout,
          replace: [[dirs.project, '<project>']],
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the CLI runtime once (SQLite, the default built-ins): under a second idle, several on a loaded machine.
    30_000,
  )
})
