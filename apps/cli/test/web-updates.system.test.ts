import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { layerNode } from '@notrecode/host'
import { Effect, FileSystem, Layer, Option, Path, Queue, Ref, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TestClock } from 'effect/testing'
import { BuildInputs } from '../../web/src/build-inputs.ts'
import type { WebBuildNews } from '../src/web-build-news.ts'
import { followWebUpdates } from '../src/web-updates.ts'

/** Stands for `apps/web/src/build.ts`: the same arguments and files, from one line of source, in milliseconds. */
const buildScript = `
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const out = process.argv[process.argv.indexOf('--out-dir') + 1]
const page = readFileSync(import.meta.dirname + '/page.txt', 'utf8')
if (page === 'broken') { console.error('src/page.txt:1:1 error: unexpected token'); process.exit(1) }
if (page === 'endless') await new Promise(() => setInterval(() => {}, 1000))
mkdirSync(out + '/assets', { recursive: true })
writeFileSync(out + '/assets/' + page + '.js', page)
writeFileSync(out + '/index.html', '<script src="/assets/' + page + '.js">')
writeFileSync(out + '/.inputs.json', '{"modules":[],"digest":"none"}')
writeFileSync(out + '/.source-commit', execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }))
`

/** A checkout whose page says `one` and is served, and the server that follows its updates. */
const following = Effect.fn('web updates scratch')(function* (
  options: { readonly onStarted?: (root: string) => Effect.Effect<void>; readonly shortFor?: number } = {},
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-updates-' }))
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-updates-home-' })
  const outDir = path.join(root, 'apps/web/dist')
  const git = (...args: ReadonlyArray<string>) =>
    spawner.string(ChildProcess.make('git', ['-C', root, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args]))
  const write = Effect.fn('web updates write')(function* (name: string, text: string) {
    yield* fs.makeDirectory(path.dirname(path.join(root, name)), { recursive: true })
    yield* fs.writeFileString(path.join(root, name), text)
  })
  /** Moves the checkout to a revision whose page says `page`, and answers its commit. */
  const update = Effect.fn('web updates move')(function* (page: string, name = 'apps/web/src/page.txt') {
    yield* write(name, page)
    yield* git('add', '.')
    yield* git('commit', '--quiet', '-m', page)

    return (yield* git('rev-parse', 'HEAD')).trim()
  })
  yield* git('init', '--quiet', '--initial-branch=main')
  yield* write('.gitignore', 'dist\nnode_modules\n')
  yield* write('apps/web/src/build.ts', buildScript)
  const first = yield* update('one')
  yield* write('apps/web/dist/index.html', '<script src="/assets/one.js">')
  yield* write('apps/web/dist/assets/one.js', 'one')
  yield* write('apps/web/dist/.source-commit', first)

  const serves = yield* Queue.unbounded<string | null>()
  const said = yield* Queue.unbounded<string>()
  const looks = yield* Ref.make(0)
  const news: WebBuildNews = {
    started: Effect.andThen(options.onStarted?.(root).pipe(Effect.orDie) ?? Effect.void, Queue.offer(said, 'started')).pipe(Effect.asVoid),
    failed: input => Effect.asVoid(Queue.offer(said, `failed: ${input.shown}`)),
    ready: () => Effect.asVoid(Queue.offer(said, 'ready')),
    unchanged: Effect.asVoid(Queue.offer(said, 'unchanged')),
  }
  yield* followWebUpdates({
    root,
    outDir,
    stagingRoot: path.join(home, 'web-build'),
    serves: Stream.fromQueue(serves),
    memoryShort: Effect.map(
      Ref.updateAndGet(looks, count => count + 1),
      count => (count <= (options.shortFor ?? 0) ? Option.some(`${count}000 MB available`) : Option.none()),
    ),
    news,
    retryAfter: 20,
  }).pipe(Effect.forkScoped)
  const read = (name: string) => fs.readFileString(path.join(outDir, name)).pipe(Effect.orElseSucceed(() => 'missing'))

  return {
    fs,
    path,
    root,
    outDir,
    first,
    write,
    update,
    read,
    looks,
    serve: (commit: string | null) => Queue.offer(serves, commit),
    next: Queue.take(said),
    page: Effect.map(read('index.html'), html => /assets\/(\w+)\.js/u.exec(html)?.[1]),
  }
})

const live = <A, E>(
  name: string,
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope | Layer.Success<typeof layerNode>>,
) => it.live(name, () => effect.pipe(Effect.scoped, Effect.provide(Layer.provideMerge(layerNode, NodeServices.layer))))

describe('the page of a server that follows updates', () => {
  live(
    'is built once per update and keeps the files open pages still ask for',
    Effect.gen(function* () {
      const { first, serve, next, update, page, read } = yield* following()
      yield* serve(first)
      assert.strictEqual(yield* next, 'unchanged')
      const second = yield* update('two')
      yield* serve(second)
      assert.deepStrictEqual([yield* next, yield* next], ['started', 'ready'])
      assert.strictEqual(yield* page, 'two')
      assert.strictEqual(yield* read('assets/two.js'), 'two')
      assert.strictEqual(yield* read('assets/one.js'), 'one')
      assert.strictEqual((yield* read('.source-commit')).trim(), second)
      yield* serve(second)
      assert.strictEqual(yield* next, 'unchanged')
    }),
  )

  live(
    'is not built again when nothing it is made of changed',
    Effect.gen(function* () {
      const { root, outDir, serve, next, update, read } = yield* following()
      yield* BuildInputs.record({ root, outDir, moduleIds: [] })
      const second = yield* update('words', 'docs/read-me.txt')
      yield* serve(second)
      assert.strictEqual(yield* next, 'unchanged')
      assert.strictEqual((yield* read('.source-commit')).trim(), second)
    }),
  )

  live(
    'never comes from a checkout that moved under the build',
    Effect.gen(function* () {
      const moved = yield* Ref.make<Effect.Effect<void>>(Effect.void)
      const { serve, next, update, page } = yield* following({ onStarted: () => Effect.flatten(Ref.getAndSet(moved, Effect.void)) })
      const second = yield* update('two')
      const third = yield* Ref.make('')
      yield* Ref.set(
        moved,
        update('three').pipe(
          Effect.flatMap(commit => Ref.set(third, commit)),
          Effect.orDie,
        ),
      )
      yield* serve(second)
      assert.strictEqual(yield* next, 'started')
      assert.match(yield* next, /^failed: the checkout moved to /u)
      assert.strictEqual(yield* page, 'one')
      yield* serve(yield* Ref.get(third))
      assert.deepStrictEqual([yield* next, yield* next], ['started', 'ready'])
      assert.strictEqual(yield* page, 'three')
    }),
  )

  live(
    'never comes from a half-moved checkout: files of another revision under an unmoved commit',
    Effect.gen(function* () {
      const half = yield* Ref.make<Effect.Effect<void>>(Effect.void)
      const { serve, next, update, write, page } = yield* following({ onStarted: () => Effect.flatten(Ref.getAndSet(half, Effect.void)) })
      const second = yield* update('two')
      yield* Ref.set(half, write('apps/web/src/page.txt', 'half').pipe(Effect.orDie))
      yield* serve(second)
      assert.strictEqual(yield* next, 'started')
      assert.match(yield* next, /^failed: apps\/web\/src\/page\.txt is edited in the checkout/u)
      assert.strictEqual(yield* page, 'one')
      yield* write('apps/web/src/page.txt', 'two')
      assert.deepStrictEqual([yield* next, yield* next], ['started', 'ready'])
      assert.strictEqual(yield* page, 'two')
    }),
  )

  live(
    'waits while the machine is short of memory, and says once why and since when',
    Effect.gen(function* () {
      const { serve, next, update, page, looks } = yield* following({ shortFor: 3 })
      yield* serve(yield* update('two'))
      assert.match(
        yield* next,
        /^failed: this machine is short of memory, so the new page waits \(1000 MB available\); this page is behind since \d{4}-\d\d-\d\d \d\d:\d\d UTC$/u,
      )
      assert.strictEqual(yield* page, 'one')
      assert.deepStrictEqual([yield* next, yield* next], ['started', 'ready'])
      assert.strictEqual(yield* Ref.get(looks), 4)
      assert.strictEqual(yield* page, 'two')
    }),
  )

  live(
    'stays when a build fails, with the reason, until an update that builds',
    Effect.gen(function* () {
      const { serve, next, update, page } = yield* following()
      yield* serve(yield* update('broken'))
      assert.strictEqual(yield* next, 'started')
      assert.match(yield* next, /^failed: src\/page\.txt:1:1 error: unexpected token; this page is behind since /u)
      assert.strictEqual(yield* page, 'one')
      yield* serve(yield* update('two'))
      assert.deepStrictEqual([yield* next, yield* next], ['started', 'ready'])
      assert.strictEqual(yield* page, 'two')
    }),
  )

  it.effect('is behind since the first update it missed, until it is the right one again', () =>
    Effect.gen(function* () {
      const { serve, next, update } = yield* following()
      const missed = Effect.gen(function* () {
        assert.strictEqual(yield* next, 'started')

        return /behind since (.*)$/u.exec(yield* next)?.[1]
      })
      yield* TestClock.setTime(Date.UTC(2026, 11, 24, 5, 7))
      yield* serve(yield* update('broken'))
      assert.strictEqual(yield* missed, '2026-12-24 05:07 UTC')
      yield* TestClock.setTime(Date.UTC(2026, 11, 24, 6, 30))
      yield* serve(yield* update('still broken', 'docs/read-me.txt'))
      assert.strictEqual(yield* missed, '2026-12-24 05:07 UTC')
      yield* serve(yield* update('two'))
      assert.deepStrictEqual([yield* next, yield* next], ['started', 'ready'])
      yield* serve(yield* update('broken'))
      assert.strictEqual(yield* missed, '2026-12-24 06:30 UTC')
    }).pipe(Effect.scoped, Effect.provide(Layer.provideMerge(layerNode, NodeServices.layer))),
  )

  live(
    'gives up a build the moment the next update takes the checkout',
    Effect.gen(function* () {
      const { serve, next, update, page } = yield* following()
      yield* serve(yield* update('endless'))
      assert.strictEqual(yield* next, 'started')
      yield* serve(null)
      yield* serve(yield* update('two'))
      // The lock of the build that was given up is free again, or this one would wait for it.
      assert.deepStrictEqual([yield* next, yield* next], ['started', 'ready'])
      assert.strictEqual(yield* page, 'two')
    }),
  )

  live(
    'names no file that has not arrived: a copy that breaks leaves the page before it',
    Effect.gen(function* () {
      const { fs, path, outDir, serve, next, update, page, write } = yield* following()
      // A folder where the new file goes: the copy cannot put it there.
      yield* write('apps/web/dist/assets/two.js/in-the-way', '')
      yield* serve(yield* update('two'))
      assert.strictEqual(yield* next, 'started')
      assert.match(yield* next, /^failed: /u)
      assert.strictEqual(yield* page, 'one')
      yield* fs.remove(path.join(outDir, 'assets/two.js'), { recursive: true })
      let word = yield* next
      while (word === 'started') word = yield* next
      assert.strictEqual(word, 'ready')
      assert.strictEqual(yield* page, 'two')
    }),
  )
})
