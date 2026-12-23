import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { CheckoutUpdate } from '../src/checkout-update.ts'
import { Sources } from '../src/sources.ts'

/**
 * A server that stays on its revision loads a package from the folder that revision linked, long after an update installed
 * another version. pnpm deletes the folders no lockfile names on the first install a week after its last clean-up. git and
 * pnpm are real; the package is a directory of the checkout, so nothing is fetched.
 */

const command = (cwd: string, name: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({ command: name, args, cwd, hint: `${name} is required for this test` })

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  command(cwd, 'git', '-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args)

const foldersAfterUpdate = Effect.fn('package folders after an update')(function* (keepOldPackages: boolean) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-packages-' })
  const origin = path.join(root, 'origin')
  const checkout = path.join(root, 'checkout')
  yield* fs.makeDirectory(origin)
  yield* git(origin, 'init', '--quiet', '--initial-branch=main')
  yield* fs.writeFileString(path.join(origin, '.gitignore'), 'node_modules\n')
  for (const version of ['one', 'two']) {
    yield* fs.makeDirectory(path.join(origin, version))
    yield* fs.writeFileString(path.join(origin, version, 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }))
  }
  const dependOn = Effect.fn('depend on')(function* (version: string) {
    yield* fs.writeFileString(path.join(origin, 'package.json'), JSON.stringify({ name: 'app', private: true, dependencies: { dep: `file:./${version}` } }))
    yield* command(origin, 'pnpm', 'install', '--lockfile-only', '--offline', '--no-frozen-lockfile')
    yield* git(origin, 'add', '.')
    yield* git(origin, 'commit', '--quiet', '-m', version)
  })
  yield* dependOn('one')
  yield* git(root, 'clone', '--quiet', origin, checkout)
  yield* command(checkout, 'pnpm', 'install', '--frozen-lockfile', '--offline')
  const state = path.join(checkout, 'node_modules', '.modules.yaml')
  const before = yield* fs.readFileString(state)
  const longAgo = before.replace(/("?prunedAt"?: *)("?)[^"\n]+/u, '$1$2Thu, 01 Jan 2026 00:00:00 GMT')
  assert.notStrictEqual(longAgo, before, 'pnpm records its last clean-up here')
  yield* fs.writeFileString(state, longAgo)
  yield* dependOn('two')

  const update = yield* CheckoutUpdate.make({ checkout, remote: 'origin', branch: 'main', keepOldPackages })
  const applied = yield* update.apply()
  assert.isNull(applied.problem)

  const linked = yield* fs.readDirectory(path.join(checkout, 'node_modules', '.pnpm'))

  return linked
    .filter(name => name.startsWith('dep@'))
    .map(name => name.replace(/^dep@file\+/u, ''))
    .toSorted()
})

describe('the packages of the revision an update leaves', () => {
  // Two real pnpm installs per update.
  it.effect(
    'stay for a server that keeps its revision, although pnpm is due a clean-up',
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* foldersAfterUpdate(true), ['one', 'two'])
        assert.deepStrictEqual(yield* foldersAfterUpdate(false), ['two'], 'pnpm really was due one')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
