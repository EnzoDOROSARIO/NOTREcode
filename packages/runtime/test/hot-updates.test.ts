import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { readSourceRevision } from '@notrecode/host/source-revision'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { makeUpdateFollower } from '../src/hot-updates.ts'

/** A checkout with one plugin and one package, and the follower of a server that booted on its first revision. */
const followed = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-follow-' }))
  const git = (...args: ReadonlyArray<string>) =>
    spawner.string(ChildProcess.make('git', ['-C', root, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args]))
  /** Moves the checkout to a new revision, as an update does. */
  const update = Effect.fn('follow update')(function* (files: Record<string, string>) {
    for (const [name, content] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, name)), { recursive: true })
      yield* fs.writeFileString(path.join(root, name), content)
    }
    yield* git('add', '.')
    yield* git('commit', '--quiet', '-m', 'update')
  })
  yield* git('init', '--quiet', '--initial-branch=main')
  yield* update({ 'plugins/a/src/plugin.ts': 'one', 'packages/core/src/index.ts': 'one', 'README.md': 'one' })
  const follow = yield* makeUpdateFollower({ booted: readSourceRevision({ root }), read: () => readSourceRevision({ root }) })

  return { fs, path, root, update, follow }
})

const live = <A, E>(name: string, effect: Effect.Effect<A, E, never>) => it.live(name, () => effect)

describe('a server that follows updates', () => {
  live(
    'loads what each update changed, once, from that update',
    Effect.gen(function* () {
      const { root, update, follow } = yield* followed
      yield* update({ 'plugins/a/src/plugin.ts': 'two', 'README.md': 'two' })
      const answer = yield* follow({ reload: true })
      assert.strictEqual(answer.kind, 'load')
      if (answer.kind !== 'load') return
      assert.deepStrictEqual(answer.files, ['plugins/a/src/plugin.ts'])
      assert.strictEqual(answer.revision.textOf(`${root}/plugins/a/src/plugin.ts`), 'two')
      assert.strictEqual((yield* follow({ reload: true })).kind, 'nothing')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  live(
    'has nothing to do for a document, a test, or a save nobody committed',
    Effect.gen(function* () {
      const { fs, path, root, update, follow } = yield* followed
      yield* update({ 'README.md': 'two', 'plugins/a/test/a.test.ts': 'two' })
      yield* fs.writeFileString(path.join(root, 'plugins/a/src/plugin.ts'), 'typed by hand')
      assert.strictEqual((yield* follow({ reload: true })).kind, 'nothing')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  live(
    'loads nothing in place once an update waits for its restart: later files may need code that does not run here',
    Effect.gen(function* () {
      const { update, follow } = yield* followed
      yield* update({ 'packages/core/src/index.ts': 'two' })
      assert.strictEqual((yield* follow({ reload: false })).kind, 'restart-due')
      yield* update({ 'plugins/a/src/plugin.ts': 'needs core two' })
      const answer = yield* follow({ reload: true })
      assert.strictEqual(answer.kind, 'restart-owed')
      if (answer.kind !== 'restart-owed') return
      assert.deepStrictEqual(answer.files, ['packages/core/src/index.ts', 'plugins/a/src/plugin.ts'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  live(
    'treats a revision git cannot read as unknown, not as unchanged',
    Effect.gen(function* () {
      const { fs, path, root, update, follow } = yield* followed
      yield* update({ 'plugins/a/src/plugin.ts': 'two' })
      yield* fs.rename(path.join(root, '.git'), path.join(root, 'moved'))
      assert.strictEqual((yield* Effect.exit(follow({ reload: true })))._tag, 'Failure')
      yield* fs.rename(path.join(root, 'moved'), path.join(root, '.git'))
      assert.strictEqual((yield* follow({ reload: true })).kind, 'restart-owed')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
