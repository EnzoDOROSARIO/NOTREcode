import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { nodeHost } from '../src/node.ts'
import { SourcePin } from '../src/source-revision.ts'

/**
 * A process that runs from a checkout loads most of its code after it started, and an update moves that checkout under
 * it. Each case is one real process on a real git checkout: it starts on the first revision, the checkout is then changed
 * as an update (or half of one) would, and only then does it load the rest.
 */

const Said = Schema.fromJsonString(Schema.Struct({ answers: Schema.Record(Schema.String, Schema.String), replaced: Schema.Array(Schema.String) }))

const Started = Schema.fromJsonString(Schema.Struct({ pid: Schema.Number, value: Schema.NullOr(Schema.String), refused: Schema.NullOr(Schema.String) }))

const manifest = (name: string, exports: Record<string, string>, version = '1.0.0') => JSON.stringify({ name, version, type: 'module', exports })

/** The first revision: `user` loads its own file, two files of its neighbour `@own/lib`, data, itself and an installed package. */
const first = {
  '.gitignore': 'node_modules\n',
  'packages/user/package.json': manifest('@own/user', { '.': './src/index.ts', './self': './src/self.ts' }),
  'packages/user/src/index.ts': [
    'export const load = {',
    "  edited: () => import('./edited.ts'),",
    "  deleted: () => import('./deleted.ts'),",
    "  neighbour: () => import('@own/lib/kept'),",
    "  unexported: () => import('@own/lib/gone'),",
    "  dropped: () => import('@own/dropped'),",
    "  self: () => import('@own/user/self'),",
    "  data: () => import('./data.json', { with: { type: 'json' } }).then(module => module.default),",
    "  installed: () => import('dep'),",
    "  absolute: () => import(new URL('./absolute.ts', import.meta.url).href),",
    "  asked: () => Promise.resolve({ value: import.meta.resolve('@own/lib/gone').split('/').at(-1) }),",
    '}',
    '',
  ].join('\n'),
  'packages/user/src/edited.ts': "export const value: string = 'old'\n",
  'packages/user/src/deleted.ts': "export const value: string = 'old'\n",
  'packages/user/src/self.ts': "export const value: string = 'old'\n",
  'packages/user/src/absolute.ts': "export const value: string = 'old'\n",
  'packages/user/src/data.json': '{ "value": "old" }\n',
  'packages/lib/package.json': manifest('@own/lib', { './kept': './src/kept.ts', './gone': './src/gone.ts' }),
  'packages/dropped/package.json': manifest('@own/dropped', { '.': './src/index.ts' }),
  'packages/dropped/src/index.ts': "export const value: string = 'old'\n",
  'packages/lib/src/kept.ts': "import { inner } from './inner.ts'\nexport const value: string = inner\n",
  'packages/lib/src/inner.ts': "export const inner: string = 'old'\n",
  'packages/lib/src/gone.ts': "export const value: string = 'old'\n",
}

/** What an update writes: every file edited, one deleted, one no longer exported, a neighbour's file moved. */
const second = {
  'packages/user/src/edited.ts': "export const value: string = 'new'\n",
  'packages/user/src/deleted.ts': null,
  'packages/user/src/self.ts': 'export const value =\n',
  'packages/user/src/absolute.ts': "export const value: string = 'new'\n",
  'packages/user/src/data.json': '{ "value": "new" }\n',
  'packages/lib/package.json': manifest('@own/lib', { './kept': './src/elsewhere.ts' }),
  'packages/lib/src/inner.ts': "export const renamed: string = 'new'\n",
  'packages/lib/src/gone.ts': null,
  'packages/lib/src/elsewhere.ts': "export const value: string = 'new'\n",
}

const checkout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = path.join(yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pin-' })), 'check out')
  const git = (...args: ReadonlyArray<string>) =>
    spawner.string(ChildProcess.make('git', ['-C', root, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args]))
  const write = (files: Record<string, string | null>) =>
    Effect.forEach(
      Object.entries(files),
      ([name, content]) => {
        const file = path.join(root, name)
        return content === null
          ? fs.remove(file, { force: true })
          : Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, content))
      },
      { discard: true },
    )
  /** An installed package as pnpm lays it out: its own folder, and one link from the package that names it. */
  const install = Effect.fn('pin install')(function* (version: string) {
    const folder = path.join(root, 'node_modules', '.pnpm', `dep@${version}`, 'node_modules', 'dep')
    yield* fs.makeDirectory(folder, { recursive: true })
    yield* fs.writeFileString(path.join(folder, 'package.json'), manifest('dep', { '.': './index.js' }, version))
    yield* fs.writeFileString(path.join(folder, 'index.js'), `export const value = '${version}'\n`)
    const link = path.join(root, 'packages', 'user', 'node_modules', 'dep')
    yield* fs.makeDirectory(path.dirname(link), { recursive: true })
    yield* fs.remove(link, { force: true })
    yield* fs.symlink(folder, link)
  })
  yield* write(first)
  yield* git('init', '--quiet', '--initial-branch=main')
  yield* git('add', '.')
  yield* git('commit', '--quiet', '-m', 'first')
  yield* install('1.0.0')
  yield* fs.makeDirectory(path.join(root, 'packages', 'user', 'node_modules', '@own'), { recursive: true })
  yield* fs.symlink(path.join(root, 'packages', 'lib'), path.join(root, 'packages', 'user', 'node_modules', '@own', 'lib'))
  yield* fs.symlink(path.join(root, 'packages', 'dropped'), path.join(root, 'packages', 'user', 'node_modules', '@own', 'dropped'))
  // An earlier install cut short left a link to nowhere: it stops nothing.
  yield* fs.symlink(path.join(root, 'nowhere'), path.join(root, 'packages', 'user', 'node_modules', 'dangling'))

  /** Starts the process, runs `change` once it holds its first modules, and answers what it loaded afterwards. */
  const loadsAfter = Effect.fn('pin loads after')(function* (mode: 'pinned' | 'plain', change: Effect.Effect<unknown, unknown>) {
    const go = yield* Deferred.make<string>()
    const module = yield* path.fromFileUrl(new URL('./fixtures/pinned-process.mjs', import.meta.url))
    const child = yield* spawner.spawn(
      ChildProcess.make(nodeHost.execPath, [module, new URL('../src/source-revision.ts', import.meta.url).href, root, mode], {
        stdin: { stream: Stream.fromEffect(Deferred.await(go)).pipe(Stream.encodeText) },
        stderr: 'inherit',
      }),
    )
    const lines = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.tap(line => (line === 'ready' ? Effect.andThen(change, Deferred.succeed(go, 'go\n')) : Effect.void)),
      Stream.runCollect,
    )

    return yield* Schema.decodeUnknownEffect(Said)(lines.at(-1))
  }, Effect.scoped)

  /** Starts a process that pins itself first, with `marker` left in the git directory by an update; what it printed and its pid. */
  const starts = Effect.fn('pin starts')(function* (marker: string | undefined) {
    if (marker !== undefined) yield* fs.writeFileString(path.join(root, '.git', SourcePin.cutMoveFile), marker)
    const module = yield* path.fromFileUrl(new URL('./fixtures/pinned-start.mjs', import.meta.url))
    const child = yield* spawner.spawn(
      ChildProcess.make(nodeHost.execPath, [module, new URL('../src/source-revision.ts', import.meta.url).href, root], { stderr: 'inherit' }),
    )
    const printed = yield* child.stdout.pipe(Stream.decodeText, Stream.mkString)

    return { pid: Number(child.pid), said: yield* Schema.decodeUnknownEffect(Started)(printed) }
  }, Effect.scoped)

  return { fs, path, root, git, write, install, loadsAfter, starts }
})

const names = ['edited', 'deleted', 'neighbour', 'unexported', 'dropped', 'self', 'data', 'absolute'] as const
const onOld = { ...Object.fromEntries(names.map(name => [name, 'old'])), installed: '1.0.0', asked: 'gone.ts' }

const live = <A, E>(name: string, effect: Effect.Effect<A, E, never>) => it.live(name, () => effect, 30_000)

describe('a process pinned on its revision', () => {
  live(
    'loads its own code after the checkout moved to another revision and its packages were installed again',
    Effect.gen(function* () {
      const { fs, path, root, git, write, install, loadsAfter } = yield* checkout
      const said = yield* loadsAfter(
        'pinned',
        Effect.gen(function* () {
          yield* write(second)
          yield* fs.remove(path.join(root, 'packages/dropped'), { recursive: true })
          yield* git('add', '.')
          yield* git('commit', '--quiet', '-m', 'second')
          yield* install('2.0.0')
        }),
      )
      assert.deepStrictEqual(said.answers, onOld)
      assert.isFalse(yield* fs.exists(path.join(root, 'packages/user/src/deleted.ts')))
      assert.include(said.replaced, 'packages/user/src/deleted.ts')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  live(
    'loads its own code from a checkout cut halfway: HEAD still names its revision, the files are of both, a link is gone',
    Effect.gen(function* () {
      const { fs, path, root, write, loadsAfter } = yield* checkout
      const said = yield* loadsAfter(
        'pinned',
        Effect.gen(function* () {
          yield* write({
            'packages/user/src/edited.ts': '',
            'packages/user/src/deleted.ts': null,
            'packages/lib/src/inner.ts': second['packages/lib/src/inner.ts'],
          })
          yield* fs.remove(path.join(root, 'packages/user/node_modules/dep'))
          yield* fs.remove(path.join(root, 'packages/user/node_modules/@own'), { recursive: true })
        }),
      )
      assert.deepStrictEqual(said.answers, onOld)
      // Only what differs is asked of git: the rest is the disk's, byte for byte the revision's.
      assert.deepStrictEqual(said.replaced, ['packages/lib/src/inner.ts', 'packages/user/src/deleted.ts', 'packages/user/src/edited.ts'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  live(
    'is what the pin is for: without it the same process mixes both revisions and fails',
    Effect.gen(function* () {
      const { write, install, loadsAfter } = yield* checkout
      const said = yield* loadsAfter('plain', Effect.andThen(write(second), install('2.0.0')))
      assert.strictEqual(said.answers['edited'], 'new')
      assert.strictEqual(said.answers['deleted'], 'failed: ERR_MODULE_NOT_FOUND')
      assert.strictEqual(said.answers['unexported'], 'failed: ERR_PACKAGE_PATH_NOT_EXPORTED')
      assert.strictEqual(said.answers['installed'], '2.0.0')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

/** An update cut after its first file: HEAD names the old revision, one file is of the new one; its script finishes the move. */
const cut = Effect.gen(function* () {
  const made = yield* checkout
  yield* made.write({
    'packages/user/src/edited.ts': second['packages/user/src/edited.ts'],
    'packages/user/src/self.ts': "export const value: string = 'new'\n",
  })
  yield* made.git('commit', '--quiet', '-am', 'second')
  const to = (yield* made.git('rev-parse', 'HEAD')).trim()
  yield* made.git('reset', '--quiet', '--hard', 'HEAD~1')
  yield* made.write({ 'packages/user/src/edited.ts': second['packages/user/src/edited.ts'] })
  const finish = `set -eu\ncd '${made.root}'\ngit reset --quiet --hard ${to}\n`

  return { ...made, finish, marker: made.path.join(made.root, '.git', SourcePin.cutMoveFile) }
})

describe('a pinned start', () => {
  live(
    'finishes an update that was cut short before it loads the checkout, in the same process',
    Effect.gen(function* () {
      const { fs, finish, marker, starts } = yield* cut
      const { pid, said } = yield* starts(`${finish}rm '${marker}'\n`)
      assert.deepStrictEqual(said, { pid, value: 'new new', refused: null })
      assert.isFalse(yield* fs.exists(marker))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  live(
    'loads nothing from a checkout it could not make whole, and says what to run',
    Effect.gen(function* () {
      const { marker, starts } = yield* cut
      const failed = (yield* starts("echo 'Another git process holds the lock' >&2\nexit 1\n")).said
      assert.isNull(failed.value)
      assert.include(failed.refused, 'Another git process holds the lock')
      assert.include(failed.refused, `sh ${marker}`)
      const stayed = (yield* starts('exit 0\n')).said
      assert.isNull(stayed.value, 'a script that ends well but leaves its marker did not finish the move')
      assert.include(stayed.refused, 'did not finish it')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  live(
    'starts at once on a whole checkout',
    Effect.gen(function* () {
      const { starts } = yield* checkout
      const { pid, said } = yield* starts(undefined)
      assert.deepStrictEqual(said, { pid, value: 'old old', refused: null })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
