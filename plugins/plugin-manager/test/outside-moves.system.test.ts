import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Queue, Ref } from 'effect'
import { LandPolicy } from '../src/auto-restart.ts'
import { CheckoutUpdate } from '../src/checkout-update.ts'
import type { UpdateApplied } from '../src/contracts.ts'
import { CutMove } from '../src/cut-move.ts'
import { OutsideMoves } from '../src/outside-moves.ts'
import { Sources } from '../src/sources.ts'

/**
 * A server that stays on its revision, and a checkout somebody else moves: `notre-update` in a shell fetches, moves and
 * installs without asking the server. git and pnpm are real; a package is a directory of the checkout, so nothing is fetched.
 */

const command = (cwd: string, name: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({ command: name, args, cwd, hint: `${name} is required for this test` })

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  command(cwd, 'git', '-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args)

const headOf = (cwd: string) => Effect.map(git(cwd, 'rev-parse', 'HEAD'), output => output.trim())

const pluginFile = 'plugins/runs/src/plugin.ts'
const kernelFile = 'packages/kernel/src/kernel.ts'

const write = Effect.fn('write')(function* (root: string, file: string, content: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
  yield* fs.writeFileString(path.join(root, file), content)
})

/** An origin and the checkout a server started on, at the origin's first revision. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-outside-' })
  const origin = path.join(root, 'origin')
  const checkout = path.join(root, 'checkout')
  yield* fs.makeDirectory(origin)
  yield* git(origin, 'init', '--quiet', '--initial-branch=main')
  const land = Effect.fn('land')(function* (file: string, content: string) {
    yield* write(origin, file, content)
    yield* git(origin, 'add', '.')
    yield* git(origin, 'commit', '--quiet', '-m', `change ${file}`)

    return yield* headOf(origin)
  })
  yield* write(origin, '.gitignore', 'node_modules\ndist\n')
  const startedOn = yield* land('README.md', 'first\n')
  yield* git(root, 'clone', '--quiet', origin, checkout)
  /** What `notre-update` does first. */
  const moveOutside = Effect.andThen(git(checkout, 'fetch', '--quiet', 'origin', 'main'), git(checkout, 'merge', '--ff-only', '--quiet', 'origin/main'))
  const server = (options?: { readonly startedOn?: string | undefined; readonly buildLater?: boolean }) =>
    CheckoutUpdate.make({ checkout, remote: 'origin', branch: 'main', startedOn, ...options })

  return { origin, checkout, startedOn, land, moveOutside, server }
})

/** `followOutside` for a server whose files are `heard` when it serves them. */
const look = Effect.fn('look')(function* (server: Effect.Success<ReturnType<typeof CheckoutUpdate.make>>) {
  const heard = yield* Ref.make<ReadonlyArray<string>>([])
  const found = yield* server.followOutside({ moved: ({ files }) => Ref.set(heard, files) })

  return { found, heard: yield* Ref.get(heard) }
})

/** The part of the hot watcher an update drives, writing down what it is asked. */
const hotServer = Effect.gen(function* () {
  const asked = yield* Ref.make<ReadonlyArray<string>>([])
  const note = (line: string) => Ref.update(asked, lines => [...lines, line])

  return {
    asked,
    hot: {
      hold: note('hold'),
      release: ({ reload }: { readonly reload: boolean }) => note(reload ? 'load' : 'let go'),
      covers: () => Effect.succeed(true),
    },
  }
})

type Move = Pick<UpdateApplied, 'from' | 'to' | 'files' | 'problem'>

/** Runs the looks of a server, which ends with the test, and answers the moves it takes. */
const following = Effect.fn('following')(function* (server: Effect.Success<ReturnType<typeof CheckoutUpdate.make>>, current = true) {
  const { asked, hot } = yield* hotServer
  const moves = yield* Queue.unbounded<Move>()
  const looks = yield* Queue.unbounded<string | null>()
  yield* Effect.forkScoped(
    OutsideMoves.follow({
      checkout: server,
      hot,
      current: Effect.succeed(current),
      landed: move => Queue.offer(moves, move),
      held: hold => Queue.offer(looks, hold === null ? null : hold.action),
      // Never within a test: what is seen came from the checkout's own refs.
      every: '1 hour',
    }),
  )

  return { asked, moves, looks }
})

const restarts = (applied: Move) => LandPolicy.restartsAfter({ applied, hot: true, covers: () => Effect.succeed(true) })

describe('a checkout moved from outside a server that stays on its revision', () => {
  it.live(
    'is taken as it moves: a plugin change in place, a kernel change by the restart',
    () =>
      Effect.gen(function* () {
        const { startedOn, land, moveOutside, server } = yield* fixture
        const { asked, moves, looks } = yield* following(yield* server())
        // The look at the start found nothing to take.
        assert.isNull(yield* Queue.take(looks))
        assert.deepStrictEqual(yield* Ref.get(asked), [])

        const plugin = yield* land(pluginFile, 'one\n')
        yield* moveOutside
        const first = yield* Queue.take(moves)
        assert.deepStrictEqual(first, { from: startedOn, to: plugin, files: [pluginFile], problem: null })
        assert.isFalse(yield* restarts(first))
        assert.deepStrictEqual(yield* Ref.getAndSet(asked, []), ['hold', 'load', 'let go'])

        const kernel = yield* land(kernelFile, 'one\n')
        yield* moveOutside
        const second = yield* Queue.take(moves)
        assert.deepStrictEqual(second, { from: plugin, to: kernel, files: [kernelFile], problem: null })
        assert.isTrue(yield* restarts(second))
        assert.deepStrictEqual(yield* Ref.get(asked), ['hold', 'let go'])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live('is left to the generation that serves', () =>
    Effect.gen(function* () {
      const { land, moveOutside, server } = yield* fixture
      yield* land(pluginFile, 'one\n')
      yield* moveOutside
      const retired = yield* following(yield* server(), false)
      const serving = yield* following(yield* server())
      yield* Queue.take(serving.moves)
      assert.strictEqual(yield* Queue.size(retired.moves), 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is taken once, whichever generation looks, and never by a server that reads the disk', () =>
    Effect.gen(function* () {
      const { land, moveOutside, server } = yield* fixture
      yield* land(pluginFile, 'one\n')
      yield* moveOutside
      assert.strictEqual((yield* look(yield* server({ startedOn: undefined }))).found.kind, 'none')
      assert.strictEqual((yield* look(yield* server())).found.kind, 'taken')
      assert.strictEqual((yield* look(yield* server())).found.kind, 'none')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect("is not followed onto a person's own revision", () =>
    Effect.gen(function* () {
      const { checkout, server } = yield* fixture
      yield* write(checkout, pluginFile, 'mine\n')
      yield* git(checkout, 'add', '.')
      yield* git(checkout, 'commit', '--quiet', '-m', 'mine')
      assert.strictEqual((yield* look(yield* server())).found.kind, 'none')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect("is not mistaken for the server's own update", () =>
    Effect.gen(function* () {
      const { land, server } = yield* fixture
      yield* land(kernelFile, 'one\n')
      const updates = yield* server()
      assert.isNull((yield* updates.apply()).problem)
      assert.strictEqual((yield* look(updates)).found.kind, 'none')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('counts in the next update when that one comes first', () =>
    Effect.gen(function* () {
      const { land, moveOutside, server } = yield* fixture
      yield* land(kernelFile, 'one\n')
      yield* moveOutside
      yield* land(pluginFile, 'one\n')
      const applied = yield* (yield* server()).apply()
      assert.deepStrictEqual(applied.files, [kernelFile, pluginFile])
      assert.isTrue(yield* restarts(applied))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('waits while an update that was cut short is not finished', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { checkout, land, moveOutside, server } = yield* fixture
      yield* land(pluginFile, 'one\n')
      yield* moveOutside
      const marker = `${checkout}/.git/${CutMove.file}`
      yield* fs.writeFileString(marker, 'exit 0\n')
      const updates = yield* server()
      const { found, heard } = yield* look(updates)
      assert.include(found.kind === 'waits' ? found.hold.action : '', marker)
      assert.deepStrictEqual(heard, [])
      yield* fs.remove(marker)
      assert.strictEqual((yield* look(updates)).found.kind, 'taken')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('waits for the command it must match when that is built apart from the update', () =>
    Effect.gen(function* () {
      const { checkout, startedOn, land, moveOutside, server } = yield* fixture
      yield* write(checkout, 'apps/cli/dist/notre.mjs', '')
      yield* write(checkout, 'apps/cli/dist/.source-commit', startedOn)
      yield* land('apps/cli/build.ts', '')
      const head = yield* land(kernelFile, 'one\n')
      yield* moveOutside
      const updates = yield* server({ buildLater: true })
      const { found } = yield* look(updates)
      assert.include(found.kind === 'waits' ? found.hold.action : '', 'node apps/cli/build.ts --no-binaries')
      yield* write(checkout, 'apps/cli/dist/.source-commit', head)
      assert.strictEqual((yield* look(updates)).found.kind, 'taken')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Four real pnpm installs.
  it.effect(
    'waits for the install of new packages, and an update that comes first runs it',
    () =>
      Effect.gen(function* () {
        const { origin, checkout, land, moveOutside, server } = yield* fixture
        const dependOn = Effect.fn('depend on')(function* (version: string) {
          yield* write(origin, `${version}/package.json`, JSON.stringify({ name: 'dep', version: '1.0.0' }))
          yield* write(origin, 'package.json', JSON.stringify({ name: 'app', private: true, dependencies: { dep: `file:./${version}` } }))
          yield* command(origin, 'pnpm', 'install', '--lockfile-only', '--offline', '--no-frozen-lockfile')
          yield* land(pluginFile, `${version}\n`)
        })
        const install = command(checkout, 'pnpm', 'install', '--frozen-lockfile', '--offline')
        yield* dependOn('one')
        yield* moveOutside
        yield* install
        const updates = yield* server({ startedOn: yield* headOf(checkout) })

        yield* dependOn('two')
        yield* moveOutside
        const waiting = yield* look(updates)
        assert.include(waiting.found.kind === 'waits' ? waiting.found.hold.action : '', 'pnpm install --frozen-lockfile')
        assert.deepStrictEqual(waiting.heard, [])
        yield* install
        const { found } = yield* look(updates)
        assert.isTrue(found.kind === 'taken' && (yield* restarts(found.move)), 'new packages need a new process')

        yield* dependOn('three')
        yield* moveOutside
        yield* land(pluginFile, 'four\n')
        const applied = yield* updates.apply()
        assert.deepStrictEqual(applied.ran, ['pnpm install --frozen-lockfile'])
        assert.strictEqual((yield* look(updates)).found.kind, 'none')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
