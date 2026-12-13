import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { PublishPlan } from '../src/contracts.ts'
import { Publish } from '../src/publish.ts'
import { Sources } from '../src/sources.ts'
import { writeGreeter } from './harness.ts'

/**
 * `notre plugins publish` for the simplest source, GitHub (plans/work/marketplace-plan.md D6): it checks the plugin is
 * ready to share — a valid manifest, a GitHub remote, a clean tree, a version tag — names the one line others install
 * it with, and pushes the tag only when asked.
 */
const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({
    command: 'git',
    args: ['-c', 'user.name=notrecode', '-c', 'user.email=notrecode@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args],
    cwd,
    hint: 'git is required for this test',
  })

/** A greeter repository whose fetch URL is on GitHub and whose pushes land in a local bare repository. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-publish-' })
  const working = path.join(root, 'greeter')
  const bare = path.join(root, 'bare.git')
  yield* writeGreeter({ directory: working, version: '1.2.0' })
  yield* git(root, 'init', '--quiet', '--bare', bare)
  yield* git(working, 'init', '--quiet', '--initial-branch=main')
  // The tag is annotated, which needs an identity: the repository's own, never the machine's.
  yield* git(working, 'config', 'user.name', 'notrecode')
  yield* git(working, 'config', 'user.email', 'notrecode@example.invalid')
  yield* git(working, 'remote', 'add', 'origin', 'git@github.com:ada/greeter.git')
  yield* git(working, 'remote', 'set-url', '--push', 'origin', bare)
  yield* git(working, 'add', '.')
  yield* git(working, 'commit', '--quiet', '-m', 'greeter 1.2.0')

  return { working, bare }
})

const checkOf = (plan: PublishPlan, check: string) => plan.checks.find(each => each.check === check)

describe('plugins publish (GitHub)', () => {
  it.live('a clean, untagged plugin names its install line and the tag it still needs; nothing is pushed', () =>
    Effect.gen(function* () {
      const { working, bare } = yield* repository
      const plan = yield* Publish.plan({ path: working, cwd: working, push: false })
      assert.strictEqual(plan.id, 'greeter')
      assert.strictEqual(plan.repository, 'ada/greeter')
      assert.strictEqual(plan.source, 'github:ada/greeter#v1.2.0')
      assert.strictEqual(plan.install, 'notre plugins add github:ada/greeter#v1.2.0')
      assert.isTrue(checkOf(plan, 'clean')?.ok)
      assert.isFalse(checkOf(plan, 'tagged')?.ok)
      assert.isFalse(plan.pushed)
      assert.include(plan.next, 'notre plugins publish --push')
      assert.strictEqual(yield* git(bare, 'tag', '--list'), '')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('uncommitted changes block the push and say how to fix them', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { working, bare } = yield* repository
      yield* fs.writeFileString(path.join(working, 'NOTES.md'), 'draft\n')
      const plan = yield* Publish.plan({ path: working, cwd: working, push: true })
      assert.isFalse(checkOf(plan, 'clean')?.ok)
      assert.isFalse(plan.pushed)
      assert.include(plan.next, 'commit')
      assert.strictEqual(yield* git(bare, 'tag', '--list'), '')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('--push tags the version and pushes the tag', () =>
    Effect.gen(function* () {
      const { working, bare } = yield* repository
      const plan = yield* Publish.plan({ path: working, cwd: working, push: true })
      assert.isTrue(plan.pushed)
      assert.strictEqual(yield* git(bare, 'tag', '--list'), 'v1.2.0')
      assert.include(plan.next, 'notre plugins add github:ada/greeter#v1.2.0')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a repository without a GitHub remote says how to put it there', () =>
    Effect.gen(function* () {
      const { working } = yield* repository
      yield* git(working, 'remote', 'remove', 'origin')
      const plan = yield* Publish.plan({ path: working, cwd: working, push: true })
      assert.isNull(plan.source)
      assert.isFalse(checkOf(plan, 'github')?.ok)
      assert.include(checkOf(plan, 'github')?.fix ?? '', 'gh repo create')
      assert.isFalse(plan.pushed)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
