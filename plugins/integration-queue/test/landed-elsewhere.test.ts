import * as NodeServices from '@effect/platform-node/NodeServices'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { makePlaceReader } from '../src/change-place.ts'
import { makeRefusalFacts, type RefusalFactsRequest } from '../src/landed-elsewhere.ts'
import { always, answeredPrograms } from './answered-programs.ts'

/** main@origin holds `one` and `two`; each line forks from base and is pushed under its own origin ref. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-landed-elsewhere-' })
  const repo = path.join(directory, 'repo')
  const config = path.join(directory, 'jj-config.toml')
  yield* fs.writeFileString(config, '')
  const env = { JJ_CONFIG: config, JJ_USER: 'Scratch', JJ_EMAIL: 'scratch@example.invalid' }
  const run = Effect.fn('scratch repo run')(function* (command: string, args: ReadonlyArray<string>, cwd = repo) {
    const ran = yield* captureProcess({ command, args, cwd, env, timeout: '30 seconds', maxBytes: 64 * 1024 })
    if (ran.exitCode !== 0) return yield* Effect.die(new Error(`${command} ${args.join(' ')}: ${ran.stderr}`))

    return ran.stdout.trim()
  })
  const commitFile = Effect.fn('scratch repo commit')(function* (file: string, text: string, message: string) {
    yield* fs.writeFileString(path.join(repo, file), text)
    yield* run('jj', ['commit', '-m', message])

    return yield* run('jj', ['log', '-r', '@-', '--no-graph', '-T', 'commit_id'])
  })
  yield* run('jj', ['git', 'init', 'repo'], directory)
  const base = yield* commitFile('a.txt', 'base\n', 'base')
  yield* commitFile('one.txt', 'one\n', 'feat: one')
  const main = yield* commitFile('two.txt', 'two as landed\n', 'feat: two')
  const line = Effect.fn('scratch line')(function* (file: string, text: string, message: string) {
    yield* run('jj', ['new', base])

    return yield* commitFile(file, text, message)
  })
  const samePatch = yield* line('one.txt', 'one\n', 'feat: one, as first queued')
  const sameTitle = yield* line('two.txt', 'two before the fix\n', 'feat: two')
  const open = yield* line('three.txt', 'three\n', 'feat: three')
  const gitDir = yield* run('jj', ['git', 'root'])
  const refs = [
    ['main', main],
    ['l-same-patch', samePatch],
    ['l-same-title', sameTitle],
    ['l-open', open],
    ['l-pushed', samePatch],
  ] as const
  yield* Effect.forEach(refs, ([name, commit]) => run('git', ['--git-dir', gitDir, 'update-ref', `refs/remotes/origin/${name}`, commit]))

  const move = (name: string, commit: string) => run('git', ['--git-dir', gitDir, 'update-ref', `refs/remotes/origin/${name}`, commit])

  return { repo, move, samePatch, sameTitle, open, main, base, line, commitFile, run }
})

/** The real spawner, and the name of each program started through it. */
const countedSpawner = Effect.gen(function* () {
  const real = yield* ChildProcessSpawner.ChildProcessSpawner
  const started: Array<string> = []
  const spawner = ChildProcessSpawner.make(command => {
    if (command._tag === 'StandardCommand') started.push(command.command)

    return real.spawn(command)
  })

  return { spawner, startedSince: () => started.splice(0) }
})

/** Asks, and answers what git said once the check behind the read ended. */
const checked = Effect.fnUntraced(function* (facts: ReturnType<typeof makeRefusalFacts>, input: RefusalFactsRequest) {
  yield* facts.read(input)
  yield* facts.settled

  return facts.known()
})

describe('refusal facts', () => {
  it.live(
    'a refused line is on main by patch-id or by its titles; a new commit and a missing ref are not, and one found on main is never judged again',
    () =>
      Effect.gen(function* () {
        const { spawner, startedSince } = yield* countedSpawner
        const { repo, move, samePatch, open } = yield* scratch
        const facts = makeRefusalFacts(spawner)
        const bookmarks = ['l-same-patch', 'l-same-title', 'l-open', 'l-never-pushed']

        const first = yield* checked(facts, { repo, bookmarks, version: '1' })
        assert.deepStrictEqual([...first.landed].toSorted(), ['l-same-patch', 'l-same-title'])
        assert.deepStrictEqual([...first.gone], ['l-never-pushed'])
        assert.deepStrictEqual(startedSince(), ['jj', 'git', 'bash'])

        // The same ledger costs nothing; a new refusal with no branch costs the one listing.
        assert.strictEqual(yield* facts.read({ repo, bookmarks, version: '1' }), first)
        assert.deepStrictEqual(startedSince(), [])
        const second = yield* checked(facts, { repo, bookmarks: [...bookmarks, 'l-lost-its-branch'], version: '2' })
        assert.deepStrictEqual([...second.landed].toSorted(), ['l-same-patch', 'l-same-title'])
        assert.deepStrictEqual([...second.gone], ['l-never-pushed', 'l-lost-its-branch'])
        assert.deepStrictEqual(startedSince(), ['git'])

        // A verdict belongs to the commit, whichever branch stands there.
        yield* move('l-open', samePatch)
        const moved = yield* checked(facts, { repo, bookmarks, version: '3' })
        assert.deepStrictEqual([...moved.landed].toSorted(), ['l-open', 'l-same-patch', 'l-same-title'])
        assert.deepStrictEqual(startedSince(), ['git'])

        yield* move('l-same-patch', open)
        const pushedAgain = yield* checked(facts, { repo, bookmarks, version: '4' })
        assert.deepStrictEqual([...pushedAgain.landed].toSorted(), ['l-open', 'l-same-title'], 'new work under a landed name is judged')
        assert.deepStrictEqual(startedSince(), ['git', 'bash'])

        const onAnother = yield* checked(facts, { repo, bookmarks: ['l-same-title'], base: 'l-same-title', version: '5' })
        assert.deepStrictEqual([...onAnother.landed], ['l-same-title'], 'the branch the queue lands on is asked, not main')
        assert.deepStrictEqual(startedSince(), ['git', 'bash'])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // 2026-12-24: one `git log` and one search of main's 5,000 titles per commit made this check 25 s for 20 lines.
  it.live(
    'the titles of a line are looked up in one go, however many commits it has',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { repo, move, line, commitFile } = yield* scratch
        const trace = `${repo}/git-trace.log`
        const real = yield* ChildProcessSpawner.ChildProcessSpawner
        const spawner = ChildProcessSpawner.make(command => real.spawn(ChildProcess.setEnv(command, { GIT_TRACE: trace })))
        yield* line('one.txt', 'one before the fix\n', 'feat: one')
        const held = yield* commitFile('two.txt', 'two before the fix\n', 'feat: two')
        yield* line('one.txt', 'one before the fix\n', 'feat: one')
        yield* commitFile('two.txt', 'two before the fix\n', 'feat: two')
        const open = yield* commitFile('four.txt', 'four\n', 'feat: tw')
        yield* move('l-held', held)
        yield* move('l-open', open)

        const known = yield* checked(makeRefusalFacts(spawner), { repo, bookmarks: ['l-held', 'l-open'], version: '1' })
        assert.deepStrictEqual([...known.landed], ['l-held'], 'a title that is only the start of one on main is not on main')
        const logs = (yield* fs.readFileString(trace)).split('\n').filter(text => text.includes('built-in: git log'))
        assert.strictEqual(logs.length, 3, 'one for the titles of main, one for each line')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live('a check cut half-way keeps what it found, and only what is still open is asked again once main moved', () =>
    Effect.gen(function* () {
      let main = 'm1'
      let cut = true
      const asked: Array<ReadonlyArray<string>> = []
      const spawner = yield* answeredPrograms({
        jj: always({ stdout: '/store\n' }),
        git: () => Effect.sync(() => ({ stdout: `${main} main\naaa l-a\nbbb l-b\n` })),
        bash: ({ args }) =>
          Effect.sync(() => {
            const names = args.slice(5)
            asked.push(names)
            if (cut) return { code: 143, stdout: 'held aaa l-a\n' }

            return { stdout: names.map(name => `${main === 'm2' ? 'held' : 'open'} ${name === 'l-a' ? 'aaa' : 'bbb'} ${name}\n`).join('') }
          }),
      })
      const facts = makeRefusalFacts(spawner)
      const landedAt = (version: string) => Effect.map(checked(facts, { repo: '/repo', bookmarks: ['l-a', 'l-b'], version }), known => [...known.landed])

      assert.deepStrictEqual(yield* landedAt('1'), ['l-a'])
      cut = false
      assert.deepStrictEqual(yield* landedAt('2'), ['l-a'])
      assert.deepStrictEqual(yield* landedAt('3'), ['l-a'])
      assert.deepStrictEqual(asked.splice(0), [['l-a', 'l-b'], ['l-b']], 'main did not move, so the last check asked nothing')
      main = 'm2'
      assert.deepStrictEqual(yield* landedAt('4'), ['l-a', 'l-b'])
      assert.deepStrictEqual(asked, [['l-b']])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('while main is still being compared, the first read already knows which branches are gone, and later reads do not wait', () =>
    Effect.gen(function* () {
      const spawner = yield* answeredPrograms({
        jj: always({ stdout: '/store\n' }),
        git: always({ stdout: 'm1 main\naaa l-a\n' }),
        bash: () => Effect.never,
      })
      const facts = makeRefusalFacts(spawner)
      const request = { repo: '/repo', bookmarks: ['l-a', 'l-gone'], version: '1' }
      const first = yield* facts.read(request)
      assert.deepStrictEqual([[...first.landed], [...first.gone]], [[], ['l-gone']])
      assert.strictEqual(yield* facts.read({ ...request, version: '2' }), first)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a listing git could not give leaves the last answer', () =>
    Effect.gen(function* () {
      let broken = false
      const spawner = yield* answeredPrograms({
        jj: always({ stdout: '/store\n' }),
        git: () => Effect.sync(() => (broken ? { code: 128, stderr: 'fatal: no store' } : { stdout: 'm1 main\naaa l-a\n' })),
        bash: always({ stdout: 'held aaa l-a\n' }),
      })
      const facts = makeRefusalFacts(spawner)
      const bookmarks = ['l-a', 'l-gone']
      const before = yield* checked(facts, { repo: '/repo', bookmarks, version: '1' })
      assert.deepStrictEqual([[...before.landed], [...before.gone]], [['l-a'], ['l-gone']])
      broken = true
      assert.strictEqual(yield* checked(facts, { repo: '/repo', bookmarks, version: '2' }), before)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live(
    'lines whose branches are all gone cost one listing',
    () =>
      Effect.gen(function* () {
        const { spawner, startedSince } = yield* countedSpawner
        const { repo } = yield* scratch
        const bookmarks = Array.from({ length: 300 }, (_, index) => `l-gone-${String(index)}`)
        const facts = yield* checked(makeRefusalFacts(spawner), { repo, bookmarks, version: '1' })
        assert.strictEqual(facts.gone.size, 300)
        assert.strictEqual(facts.landed.size, 0)
        assert.deepStrictEqual(startedSince(), ['jj', 'git'])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})

describe('the place of a change', () => {
  it.live(
    'a change is found on main, in the line it was regrouped into, or across the lines that share it, by any name it has',
    () =>
      Effect.gen(function* () {
        const { spawner } = yield* countedSpawner
        const { repo, move, samePatch, sameTitle, open, main, base, line, commitFile, run } = yield* scratch
        const read = makePlaceReader(spawner)
        const placeOf = (names: ReadonlyArray<string>, lines: ReadonlyArray<string> = [], branch = 'main') => read({ repo, base: branch, names, open: lines })

        // Landed under another commit: by its patch (main's tip answers, no title matches), and by its title.
        assert.deepInclude(yield* placeOf([samePatch]), { commit: samePatch, main, lines: [] })
        assert.deepInclude(yield* placeOf([sameTitle.slice(0, 12)]), { commit: sameTitle, title: 'feat: two', main })
        assert.deepInclude(yield* placeOf([base]), { commit: base, main: base })

        // Nobody queued it; then the lead queues it rebased, in a line of its own name.
        assert.deepInclude(yield* placeOf(['l-open'], ['l-same-title']), { commit: open, main: null, lines: [] })
        const regrouped = yield* line('three.txt', 'three\n', 'chore: a line of the lead')
        yield* move('l-regrouped', regrouped)
        assert.deepInclude(yield* placeOf(['l-open'], ['l-same-title', 'l-regrouped']), { commit: open, main: null, lines: ['l-regrouped'] })
        assert.isNotNull((yield* placeOf(['l-open'], [], 'l-regrouped'))?.main, 'the branch the queue lands on is asked, not main')

        // Two commits, each taken into a line of its own: only the two lines together hold the change.
        yield* run('jj', ['new', regrouped])
        const stack = yield* commitFile('four.txt', 'four\n', 'feat: four')
        const four = yield* line('four.txt', 'four\n', 'feat: four, alone')
        yield* move('l-four', four)
        assert.deepInclude(yield* placeOf([stack], ['l-four']), { main: null, lines: [] })
        assert.deepInclude(yield* placeOf([stack], ['l-regrouped', 'l-four']), { main: null, lines: ['l-regrouped', 'l-four'] })

        // A change id names it too, a deleted branch falls back to its commit, and an unknown name is no change.
        const change = yield* run('jj', ['log', '-r', open, '--no-graph', '-T', 'change_id'])
        assert.strictEqual((yield* placeOf([change]))?.commit, open)
        assert.strictEqual((yield* placeOf(['l-deleted', open]))?.commit, open)
        assert.isNull(yield* placeOf(['l-never-was']))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'waits that ask together share one look, and a change is judged again only once main or an open line moved',
    () =>
      Effect.gen(function* () {
        const { spawner, startedSince } = yield* countedSpawner
        const { repo, move, samePatch, sameTitle, open } = yield* scratch
        const read = makePlaceReader(spawner)
        const looks = () => startedSince().filter(program => program === 'bash').length
        const ask = (name: string) => read({ repo, base: 'main', names: [name], open: ['l-same-title'] })
        const names = Array.from({ length: 12 }, (_, index) => [samePatch, sameTitle, open, 'l-never-was'][index % 4] ?? '')
        startedSince()

        const places = yield* Effect.forEach(names, ask, { concurrency: 'unbounded' })
        assert.deepStrictEqual(
          places.map(place => (place === null ? 'unknown' : place.main === null ? 'open' : 'landed')),
          names.map(name => (name === 'l-never-was' ? 'unknown' : name === open ? 'open' : 'landed')),
        )
        assert.isAtMost(looks(), 2, 'twelve waits started a look each')

        yield* ask(open)
        assert.strictEqual(looks(), 0, 'nothing moved, so git has nothing new to say')
        yield* move('main', open)
        assert.strictEqual((yield* ask(open))?.main, open)
        assert.strictEqual(looks(), 1)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a wait that asks while a look runs gets the answer of the next one, never of the look that started before it',
    () =>
      Effect.gen(function* () {
        const { spawner: real } = yield* countedSpawner
        const { repo, move, open } = yield* scratch
        const started = yield* Deferred.make<void>()
        const moved = yield* Deferred.make<void>()
        // The first look has asked git and waits here, with its answer still to come, until main moved.
        const spawner = ChildProcessSpawner.make(command =>
          command._tag === 'StandardCommand' && command.command === 'bash'
            ? real.spawn(command).pipe(
                Effect.tap(child => child.exitCode),
                Effect.tap(() => Deferred.succeed(started, undefined)),
                Effect.tap(() => Deferred.await(moved)),
              )
            : real.spawn(command),
        )
        const read = makePlaceReader(spawner)
        const ask = read({ repo, base: 'main', names: ['l-open'], open: [] })

        const early = yield* Effect.forkChild(ask)
        yield* Deferred.await(started)
        yield* move('main', open)
        const late = yield* Effect.forkChild(ask, { startImmediately: true })
        yield* Deferred.succeed(moved, undefined)

        assert.isNull((yield* Fiber.join(early))?.main)
        assert.strictEqual((yield* Fiber.join(late))?.main, open)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
