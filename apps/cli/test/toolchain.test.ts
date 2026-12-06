import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { recordOutput, runCliIn, scratch } from './harness.ts'

/**
 * A host whose whole `PATH` is one fixture directory: node, pnpm and jj at their floors, the git 2.43 the fleet incident
 * hit, and a `brew` that only answers `--version`. Shell builtins only, so nothing outside it runs; the release puts the
 * host's `PATH` back.
 */
const oldGitHost = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-toolchain-host-' })
  const tool = (name: string, banner: string) =>
    Effect.andThen(
      fs.writeFileString(path.join(bin, name), `#!/bin/sh\nif [ "$1" = --version ]; then echo '${banner}'; exit 0; fi\necho "unexpected: $*" >&2; exit 2\n`),
      fs.chmod(path.join(bin, name), 0o755),
    )
  yield* tool('node', 'v24.11.1')
  yield* tool('pnpm', '12.23.0')
  yield* tool('jj', 'jj 0.46.0')
  yield* tool('git', 'git version 2.43.0')
  yield* tool('brew', 'Homebrew 4.4.0')
  const hostPath = process.env.PATH ?? ''
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      process.env.PATH = bin
    }),
    () =>
      Effect.sync(() => {
        process.env.PATH = hostPath
      }),
  )
})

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

  it.live(
    'plan names the old tool and the argv each manager would run; upgrade previews one and runs nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* oldGitHost
        const plan = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['toolchain', 'plan'] })
        assert.isTrue(plan.success, plan.output)
        assert.include(plan.stdout, 'git   2.43.0    below      floor 2.45.0')
        assert.include(plan.stdout, 'git is below 2.45.0:\n  brew upgrade git\n')
        assert.include(plan.stdout, '`mao config set doctor.toolchainUpgrade true` lets --apply run it')
        yield* recordOutput({ name: 'toolchain-plan', command: 'mao toolchain plan', text: plan.stdout, replace: [] })

        const preview = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['toolchain', 'upgrade', 'git'] })
        assert.isTrue(preview.success, preview.output)
        assert.strictEqual(
          preview.stdout.trimEnd(),
          [
            'would run brew upgrade git (git 2.43.0, floor 2.45.0)',
            'next: Run `mao config set doctor.toolchainUpgrade true`, then `mao toolchain upgrade git --apply` to run it.',
          ].join('\n'),
        )
        yield* recordOutput({ name: 'toolchain-upgrade', command: 'mao toolchain upgrade git', text: preview.stdout, replace: [] })

        const refused = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['toolchain', 'upgrade', 'git', '--apply'] })
        assert.isFalse(refused.success, 'apply is refused while the installation keeps upgrades off')
        assert.include(refused.failure?.message ?? '', 'toolchain upgrades are off on this installation')
        assert.include(refused.failure?.hint ?? '', 'mao config set doctor.toolchainUpgrade true')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the CLI runtime three times: a second each idle, several on a loaded machine.
    60_000,
  )
})
