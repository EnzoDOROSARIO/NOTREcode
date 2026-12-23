import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, FileSystem, Option, Path, Ref } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { CheckoutUpdate } from '../src/checkout-update.ts'
import { Sources } from '../src/sources.ts'

/**
 * The `notre` command built after the update instead of in it (`updates.buildCommandLater`), on real git checkouts. The
 * fixture's build script is a shell script that logs when it starts and ends, with the commit it saw at each.
 */

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({
    command: 'git',
    args: ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    cwd,
    hint: 'git is required for this test',
  })

/** `started` and `gate` are pipes: the script waits on each until the test reads the one and writes the other. */
const buildScript = (root: string, body: string) => `echo "start $(git rev-parse HEAD)" >> ${root}/log
${body}
mkdir -p apps/cli/dist
git rev-parse HEAD > apps/cli/dist/.source-commit
touch apps/cli/dist/notre.mjs
echo "end $(git rev-parse HEAD)" >> ${root}/log
`

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-bundle-' }))
  const origin = path.join(root, 'origin')
  const checkout = path.join(root, 'checkout')
  const land = (files: Readonly<Record<string, string | null>>) =>
    Effect.gen(function* () {
      for (const [file, content] of Object.entries(files)) {
        const target = path.join(origin, file)
        if (content === null) yield* fs.remove(target)
        else {
          yield* fs.makeDirectory(path.dirname(target), { recursive: true })
          yield* fs.writeFileString(target, content)
        }
      }
      yield* git(origin, 'add', '--all')
      yield* git(origin, 'commit', '--quiet', '-m', `feat: ${Object.keys(files).join(' ')}`)
    })
  yield* fs.makeDirectory(origin)
  yield* git(origin, 'init', '--quiet', '--initial-branch=main')
  yield* land({
    '.gitignore': 'dist\n',
    'apps/cli/build.ts': buildScript(
      root,
      `if [ -e ${root}/fail ]; then echo planted failure >&2; exit 3; fi; if [ -p ${root}/gate ]; then echo up > ${root}/started; read go < ${root}/gate; fi`,
    ),
    'plugins/a/src/view.ts': 'first\n',
    'plugins/a/src/hidden.ts': 'export const op = defineOperation({})\n',
  })
  yield* git(root, 'clone', '--quiet', origin, checkout)
  const make = (buildLater = true) => CheckoutUpdate.make({ checkout, remote: 'origin', branch: 'main', build: ['sh', 'apps/cli/build.ts'], buildLater })
  const log = fs.readFileString(path.join(root, 'log')).pipe(
    Effect.map(text => text.trim().split('\n')),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )
  /** Makes every later build wait after its start until `open`. */
  const gated = Effect.gen(function* () {
    yield* Sources.runCommand({ command: 'mkfifo', args: [path.join(root, 'started'), path.join(root, 'gate')], cwd: root, hint: 'mkfifo is required' })

    return { started: fs.readFileString(path.join(root, 'started')), open: fs.writeFileString(path.join(root, 'gate'), 'go\n') }
  })

  return { root, checkout, land, make, log, gated, head: git(checkout, 'rev-parse', 'HEAD') }
})

/** The later build as the plugin runs it. */
const buildOf = (update: Effect.Success<ReturnType<typeof CheckoutUpdate.make>>) => update.commandBundle?.build ?? Effect.die('no checkout')

/** An update that notes, for each `moved`, how many builds had ended by then. */
const applyNoting = (update: Effect.Success<ReturnType<typeof CheckoutUpdate.make>>, log: Effect.Effect<ReadonlyArray<string>>) =>
  Effect.gen(function* () {
    const endedBefore = yield* Ref.make<ReadonlyArray<number>>([])
    const applied = yield* update.apply({
      moved: () => Effect.flatMap(log, lines => Ref.update(endedBefore, all => [...all, lines.filter(line => line.startsWith('end')).length])),
    })

    return { applied, endedBefore: yield* Ref.get(endedBefore) }
  })

describe('the notre command built after an update', () => {
  it.live(
    'an update leaves it for later, the version says how far it is behind, and one build catches up with several updates',
    () =>
      Effect.gen(function* () {
        const { land, make, log, head } = yield* fixture
        const update = yield* make()
        assert.isNull(yield* buildOf(update))
        assert.lengthOf(yield* log, 2)
        assert.isUndefined((yield* update.version()).command)
        const built = yield* head

        // Docs and tests change nothing the command runs.
        yield* land({ 'docs/guide.md': 'words\n', 'plugins/a/test/a.test.ts': 'defineOperation(\n' })
        assert.strictEqual((yield* update.apply()).problem, null)
        assert.isUndefined((yield* update.version()).command)

        yield* land({ 'plugins/a/src/view.ts': 'second\n' })
        const { applied, endedBefore } = yield* applyNoting(update, log)
        assert.deepStrictEqual([applied.problem, applied.ran, endedBefore], [null, [], [1]])
        yield* land({ 'plugins/a/src/view.ts': 'third\n' })
        yield* update.apply()
        assert.lengthOf(yield* log, 2)
        const older = (yield* update.version()).command
        assert.deepStrictEqual([older?.commit, older?.behind], [built, 3])
        assert.include(older?.next, 'by itself')

        assert.isNull(yield* buildOf(update))
        assert.deepStrictEqual((yield* log).slice(2), [`start ${yield* head}`, `end ${yield* head}`])
        assert.isUndefined((yield* update.version()).command)
        // Nothing is owed any more.
        assert.isNull(yield* buildOf(update))
        assert.lengthOf(yield* log, 4)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a change to what the command and the server say to each other builds it before the server hears of the change',
    () =>
      Effect.gen(function* () {
        const { land, make, log } = yield* fixture
        const update = yield* make()
        yield* buildOf(update)
        for (const files of [
          { 'packages/transport/src/wire.ts': 'one\n' },
          { 'plugins/a/src/contracts.ts': 'one\n' },
          { 'plugins/a/src/store.ts': 'CREATE TABLE a\n' },
          // The operation is only in the version that went away.
          { 'plugins/a/src/hidden.ts': null },
        ]) {
          const before = (yield* log).filter(line => line.startsWith('end')).length
          yield* land(files)
          const { applied, endedBefore } = yield* applyNoting(update, log)
          assert.deepStrictEqual([applied.problem, endedBefore], [null, [before + 1]], Object.keys(files).join())
          assert.isUndefined((yield* update.version()).command)
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'such a change still counts at the next update when its own build failed',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { root, land, make, log } = yield* fixture
        const update = yield* make()
        yield* buildOf(update)
        yield* fs.writeFileString(`${root}/fail`, '')
        yield* land({ 'plugins/a/src/contracts.ts': 'one\n' })
        const failed = yield* applyNoting(update, log)
        assert.include(failed.applied.problem, 'planted failure')
        assert.deepStrictEqual(failed.endedBefore, [1])
        assert.strictEqual((yield* update.version()).command?.behind, 1)
        yield* fs.remove(`${root}/fail`)
        yield* land({ 'plugins/a/src/view.ts': 'second\n' })
        assert.lengthOf((yield* update.apply()).ran, 1)
        assert.isUndefined((yield* update.version()).command)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'an update waits for the build that runs, and that build ends although whoever asked for it is gone',
    () =>
      Effect.gen(function* () {
        const { land, make, log, gated, head } = yield* fixture
        const [builder, updater] = [yield* make(), yield* make()]
        const { started, open } = yield* gated
        const from = yield* head
        const asked = yield* Effect.forkChild(buildOf(builder))
        yield* started
        yield* Fiber.interrupt(asked)
        yield* land({ 'plugins/a/src/view.ts': 'second\n' })
        const applying = yield* Effect.forkChild(updater.apply())
        // Without the shared lock the move is over well within this.
        assert.isTrue(Option.isNone(yield* Fiber.await(applying).pipe(Effect.timeoutOption('2 seconds'))))
        assert.strictEqual(yield* head, from)
        yield* open
        yield* Fiber.join(applying)
        assert.deepStrictEqual(yield* log, [`start ${from}`, `end ${from}`])
        assert.notStrictEqual(yield* head, from)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a build that outlived its server stops a second build and an update, and a lock whose build died stops nothing',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const { checkout, land, make, log, gated, head } = yield* fixture
        const update = yield* make()
        const { started, open } = yield* gated
        const from = yield* head
        // What a killed server leaves: its build, and the lock that names it.
        const orphan = yield* spawner.spawn(ChildProcess.make('sh', ['apps/cli/build.ts'], { cwd: checkout }))
        yield* started
        const lock = `${checkout}/.git/notrecode-bundle.lock`
        yield* fs.writeFileString(lock, `${orphan.pid}\n`)
        assert.include(yield* buildOf(update), 'still runs')
        assert.isFalse(yield* update.commandBundle?.canBuild ?? Effect.succeed(true))
        yield* land({ 'plugins/a/src/view.ts': 'second\n' })
        const refused = yield* Effect.flip(update.apply())
        assert.include(refused.message, 'still being built')
        assert.strictEqual(yield* head, from)
        yield* open
        yield* orphan.exitCode
        assert.lengthOf(yield* log, 2)

        // The lock is still there: its process is gone.
        assert.isTrue(yield* fs.exists(lock))
        yield* update.apply()
        assert.notStrictEqual(yield* head, from)
        assert.isFalse(yield* fs.exists(lock))
        // A pid the machine gave to another program holds nothing either.
        const other = yield* spawner.spawn(ChildProcess.make('sleep', ['60']))
        yield* fs.writeFileString(lock, `${other.pid}\n`)
        assert.isTrue(yield* update.commandBundle?.canBuild ?? Effect.succeed(false))
        yield* other.kill()
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'left as it was, every update builds it',
    () =>
      Effect.gen(function* () {
        const { land, make, log } = yield* fixture
        const update = yield* make(false)
        yield* land({ 'plugins/a/src/view.ts': 'second\n' })
        const { applied, endedBefore } = yield* applyNoting(update, log)
        assert.deepStrictEqual([applied.ran, endedBefore], [['sh apps/cli/build.ts'], [0]])
        assert.lengthOf(yield* log, 2)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
