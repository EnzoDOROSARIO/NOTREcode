import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path } from 'effect'
import { pluginsInstall, pluginsSync, pluginsUpdate } from '../src/contracts.ts'
import { Sources } from '../src/sources.ts'
import { allowUnenforcedNetwork, scratch, session, writeGreeter } from './harness.ts'

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({
    command: 'git',
    args: ['-c', 'user.name=notrecode', '-c', 'user.email=notrecode@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    cwd,
    hint: 'git is required for this test',
  })

const greet = (name: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded('greet.say', { name }))
const invoke = <A, E>(use: (kernel: typeof Kernel.Service) => Effect.Effect<A, E>) => Effect.flatMap(Effect.service(Kernel), use)

describe('plugin manager, git sources', () => {
  it.live(
    'installs from a git repository at a ref, reproduces the locked commit with sync, and follows the branch with update',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* allowUnenforcedNetwork(dirs.home)
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const repository = path.join(dirs.sources, 'greeter-repo')
        // The plugin lives in a subdirectory, as in a monorepo.
        yield* writeGreeter({ directory: path.join(repository, 'packages', 'greeter') })
        yield* git(repository, 'init', '--quiet', '--initial-branch=main')
        yield* git(repository, 'add', '.')
        yield* git(repository, 'commit', '--quiet', '-m', 'v1')
        const first = yield* git(repository, 'rev-parse', 'HEAD')

        const installed = yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const result = yield* invoke(kernel => kernel.invoke(pluginsInstall, { source: `git+${repository}#main`, path: 'packages/greeter' }))
            assert.strictEqual(yield* greet('ada'), 'hello ada')

            return result
          }),
        })
        assert.deepStrictEqual(installed.lock.source, { _tag: 'Git', url: repository, ref: 'main', path: 'packages/greeter' })
        assert.deepStrictEqual(installed.lock.resolved, { commit: first })

        // A second installation of the same ref writes the same lock entry: the lockfile is reproducible.
        const elsewhere = path.join(dirs.root, 'home-2')
        yield* allowUnenforcedNetwork(elsewhere)
        const again = yield* session({
          home: elsewhere,
          use: invoke(kernel => kernel.invoke(pluginsInstall, { source: `git+${repository}#main`, path: 'packages/greeter' })),
        })
        assert.deepStrictEqual(again.lock, installed.lock)
        assert.strictEqual(
          yield* fs.readFileString(path.join(elsewhere, 'plugins.lock.json')),
          yield* fs.readFileString(path.join(dirs.home, 'plugins.lock.json')),
        )

        // The branch moves on.
        yield* writeGreeter({ directory: path.join(repository, 'packages', 'greeter'), version: '2.0.0', greeting: 'hi' })
        yield* git(repository, 'commit', '--quiet', '-am', 'v2')
        const second = yield* git(repository, 'rev-parse', 'HEAD')

        // Sync on a machine without the plugin files fetches the locked commit, not the branch head.
        yield* fs.remove(path.join(dirs.home, 'plugins', 'greeter'), { recursive: true })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            assert.deepStrictEqual(yield* invoke(kernel => kernel.invoke(pluginsSync, {})), [
              { id: 'greeter', integrity: installed.lock.integrity, fetched: true },
            ])
            assert.strictEqual(yield* greet('ada'), 'hello ada', 'still v1')
            const updated = yield* invoke(kernel => kernel.invoke(pluginsUpdate, { id: 'greeter' }))
            assert.deepStrictEqual(
              updated.map(each => [each.id, each.changed]),
              [['greeter', true]],
            )
            assert.strictEqual(yield* greet('ada'), 'hi ada', 'v2 serves after update, live')
          }),
        })
        const lock = JSON.parse(yield* fs.readFileString(path.join(dirs.home, 'plugins.lock.json')))
        assert.deepStrictEqual(lock.plugins.greeter.resolved, { commit: second })
        assert.strictEqual(lock.plugins.greeter.version, '2.0.0')
      }).pipe(Effect.provide(NodeServices.layer)),
    // Spawns git several times and boots four runtimes.
    60_000,
  )
})
