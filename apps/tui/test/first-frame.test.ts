import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import type { Thread } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import * as Terminal from 'effect/Terminal'
import { FirstFrame } from '../src/app/first-frame.ts'
import { type Model, TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { rememberFrames } from '../src/remember-frames.ts'
import { makeTestTerminal, scratchHome } from './harness.ts'

/**
 * The thread the previous session drew, which this installation's kernel has never heard of: only the cache can put its
 * title on screen, so a frame that carries it was painted from the cache and not from an answer.
 */
const earlier: Thread = {
  id: 'thread-from-yesterday',
  title: 'the question I asked yesterday',
  project: null,
  createdBy: { id: 'me', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
}

/** A frame ends with the synchronized-update terminator (DEC mode 2026), so the bytes split into the frames they were. */
const frames = (written: string) => written.split('\u001b[?2026l')

/**
 * Booting a kernel used to be the first thing a terminal showed: until the runtime answered, the sidebar was empty, so
 * the frame a person read while it started carried nothing. The threads the last session drew are one file away, and
 * that frame is painted from them before anything is asked of a kernel.
 */
describe('the first frame', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'paints the threads the last session left, with no kernel to ask',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          yield* FirstFrame.remember({ home, env: {}, target: undefined, threads: [earlier] })
          const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
          yield* FirstFrame.paint({ home, env: {}, color: '256', mouse: false, target: undefined }).pipe(
            Effect.provideService(Terminal.Terminal, term.terminal),
          )
          // The bytes the terminal received: this frame is written before any loop, connection or kernel exists.
          const written = term.output.join('')
          assert.include(written, earlier.title)
          assert.include(written, 'connecting')
          assert.strictEqual(term.output.length, 1, 'one paint, and nothing else has drawn yet')
        }).pipe(Effect.scoped),
      30_000,
    )

    /**
     * The bug this pins: every start wrote the one cache file, so a terminal that had once run `notre tui --url <server>`
     * painted that server's thread titles as its own at the next local start.
     */
    it.effect(
      'never paints another server’s threads at a local start, and keeps each server’s rows to itself',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const server = 'https://x.example'
          yield* FirstFrame.remember({ home, env: {}, target: server, threads: [earlier] })

          const local = yield* makeTestTerminal({ columns: 100, rows: 30 })
          yield* FirstFrame.paint({ home, env: {}, color: '256', mouse: false, target: undefined }).pipe(
            Effect.provideService(Terminal.Terminal, local.terminal),
          )
          assert.notInclude(local.output.join(''), earlier.title, 'a local start paints no server’s threads')

          const painted = yield* makeTestTerminal({ columns: 100, rows: 30 })
          yield* FirstFrame.paint({ home, env: {}, color: '256', mouse: false, target: server }).pipe(
            Effect.provideService(Terminal.Terminal, painted.terminal),
          )
          assert.include(painted.output.join(''), earlier.title, 'the server that drew them paints them')

          const elsewhere = yield* makeTestTerminal({ columns: 100, rows: 30 })
          yield* FirstFrame.paint({ home, env: {}, color: '256', mouse: false, target: 'https://y.example:8443' }).pipe(
            Effect.provideService(Terminal.Terminal, elsewhere.terminal),
          )
          assert.notInclude(elsewhere.output.join(''), earlier.title, 'each server keys its own rows')
        }).pipe(Effect.scoped),
      30_000,
    )

    it.effect(
      'paints without a cache, and remembers what a session drew for the next one',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const server = 'https://x.example'
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          /** The frame a start at `target` paints: the only way in, since the cache is this paint's own business. */
          const painted = (target: string | undefined) =>
            Effect.gen(function* () {
              const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
              yield* FirstFrame.paint({ home, env: {}, color: 'none', mouse: false, target }).pipe(Effect.provideService(Terminal.Terminal, term.terminal))

              return term.output.join('')
            })
          // A fresh installation has no cache: the frame still comes, and it carries no row it was never given.
          const first = yield* painted(server)
          assert.include(first, 'connecting to that server')
          assert.notInclude(first, earlier.title)

          yield* FirstFrame.remember({ home, env: {}, target: server, threads: [earlier] })
          assert.include(yield* painted(server), earlier.title, 'the next start at that server paints what it drew')

          yield* FirstFrame.remember({ home, env: {}, target: undefined, threads: [earlier] })
          assert.include(yield* painted(undefined), earlier.title, 'so does the next local start')

          // A cache another version wrote, or half of one, is not a start that fails: it reads as no cache at all.
          const file = path.join(home, 'tui', 'first-frame.json')
          yield* fs.writeFileString(file, '{"version":1,"at":0,"threads":[]}')
          assert.notInclude(yield* painted(undefined), earlier.title, 'a cache this version cannot read is no cache')
        }).pipe(Effect.scoped),
      30_000,
    )

    /** The whole list was 193 KB on the owner's home, written again up to several times a second (2026-12-24). */
    it.effect('keeps only the rows it draws, and follows a list that keeps changing at most every ten seconds', () =>
      Effect.gen(function* () {
        const home = yield* scratchHome({})
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = path.join(home, 'tui', 'first-frame.json')
        const remember = yield* rememberFrames({ home, env: {}, target: undefined })
        const draw = (threads: ReadonlyArray<Thread>, quit = false) => {
          const model: Model = { ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }), connection: 'ready', threads, quit }
          return Effect.andThen(remember(view(model, darkTheme), model), fs.readFileString(file))
        }
        const list = (first: string): ReadonlyArray<Thread> =>
          Array.from({ length: 300 }, (_, index) => ({ ...earlier, id: `thread-${index}`, title: index === 0 ? first : `thread ${index}` }))

        const written = yield* draw(list('first title'))
        assert.include(written, 'first title')
        assert.isBelow(written.length, 1_000, 'three hundred threads leave the eight rows a frame draws')

        yield* TestClock.adjust('9 seconds')
        assert.strictEqual(yield* draw(list('second title')), written, 'a change within ten seconds waits')
        yield* TestClock.adjust('1 second')
        assert.include(yield* draw(list('second title')), 'second title')
        assert.include(yield* draw(list('last title'), true), 'last title', 'the frame that leaves is always kept')
      }).pipe(Effect.scoped),
    )

    it.effect(
      'writes that frame before the loop the kernel answers, in the real entry point',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const host = yield* Host
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const home = yield* scratchHome({})
          yield* FirstFrame.remember({ home, env: {}, target: undefined, threads: [earlier] })
          const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-tui-first-frame-' })
          const entry = path.join(import.meta.dirname, '..', 'src', 'main.ts')
          const child = yield* spawner.spawn(
            ChildProcess.make(host.execPath, [entry, '--measure', '--home', home, '--project', project, '--color', '256'], { cwd: project }),
          )
          const [written, code] = yield* Effect.all([child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.exitCode], { concurrency: 'unbounded' })
          assert.strictEqual(Number(code), 0)
          const drawn = frames(written)
          // The first frame the terminal received is the painted one; the loop's own frame comes after it, and it is
          // the one carrying the composer, which only exists once the runtime has been loaded.
          assert.include(drawn[0] ?? '', earlier.title)
          assert.isTrue(
            drawn.slice(1).some(frame => frame.includes('enter send')),
            'the loop painted after the cached frame',
          )
        }).pipe(Effect.scoped),
      60_000,
    )
  })
})
