import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { recordOutput, runCliIn, scratch } from './harness.ts'

it.live(
  'mao config set names the profile that masks an installation write, and without a scope writes the profile that sets the key',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dirs = yield* scratch
      yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
      yield* fs.writeFileString(
        path.join(dirs.home, 'profiles', 'alex.json'),
        JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'alex', config: { plugins: { builtin: { backlog: { enabled: true } } } } }),
      )
      yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ profile: { default: 'alex' } }))
      const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

      const masked = yield* mao(['config', 'set', 'backlog.enabled', 'false', '--scope', 'installation'])
      assert.isTrue(masked.success, masked.output)
      assert.include(masked.stderr, 'the alex profile sets it to true, which wins')
      assert.notInclude(masked.stderr, 'effective value is')
      const there = yield* mao(['config', 'set', 'backlog.enabled', 'false'])
      assert.isTrue(there.success, there.output)
      assert.include(there.stdout, `[profile: ${path.join(dirs.home, 'profiles', 'alex.json')}]`)
      const effective = yield* mao(['config', 'get', 'backlog.enabled'])
      assert.include(effective.stdout, 'false')
      const undone = yield* mao(['config', 'undo'])
      assert.isTrue(undone.success, undone.output)
      assert.include(undone.stdout, `backlog.enabled = true  [profile: ${path.join(dirs.home, 'profiles', 'alex.json')}]`)

      yield* recordOutput({
        name: 'config-scope-profile',
        command: 'mao config set backlog.enabled false --scope installation && mao config set backlog.enabled false && mao config undo',
        text: `${masked.output}${there.output}${undone.output}`,
        replace: [[dirs.root, '<tmp>']],
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
)
