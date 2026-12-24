import * as NodeServices from '@effect/platform-node/NodeServices'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { makeRefusalFacts, placeOfChange } from '../src/landed-elsewhere.ts'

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

describe('refusal facts', () => {
  it.live(
    'a refused line is on main by patch-id or by its titles; a new commit and a missing ref are not, and git is asked again only when a ref moved',
    () =>
      Effect.gen(function* () {
        const { spawner, startedSince } = yield* countedSpawner
        const { repo, move, samePatch } = yield* scratch
        const factsOf = makeRefusalFacts(spawner)
        const bookmarks = ['l-same-patch', 'l-same-title', 'l-open', 'l-never-pushed']

        const first = yield* factsOf({ repo, bookmarks })
        assert.deepStrictEqual([...first.landed].toSorted(), ['l-same-patch', 'l-same-title'])
        assert.deepStrictEqual([...first.gone], ['l-never-pushed'])
        assert.deepStrictEqual(startedSince(), ['jj', 'git', 'bash'])

        // A new refusal with no branch changes the answer and costs the one listing.
        const second = yield* factsOf({ repo, bookmarks: [...bookmarks, 'l-lost-its-branch'] })
        assert.deepStrictEqual([...second.landed].toSorted(), ['l-same-patch', 'l-same-title'])
        assert.deepStrictEqual([...second.gone], ['l-never-pushed', 'l-lost-its-branch'])
        assert.deepStrictEqual(startedSince(), ['git'])

        yield* move('l-open', samePatch)
        const moved = yield* factsOf({ repo, bookmarks })
        assert.deepStrictEqual([...moved.landed].toSorted(), ['l-open', 'l-same-patch', 'l-same-title'])
        assert.deepStrictEqual(startedSince(), ['git', 'bash'])

        const onAnother = yield* factsOf({ repo, bookmarks: ['l-same-title'], base: 'l-same-title' })
        assert.deepStrictEqual([...onAnother.landed], ['l-same-title'], 'the branch the queue lands on is asked, not main')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'lines whose branches are all gone cost one listing, and a repo git cannot answer for says nothing',
    () =>
      Effect.gen(function* () {
        const { spawner, startedSince } = yield* countedSpawner
        const { repo } = yield* scratch
        const bookmarks = Array.from({ length: 300 }, (_, index) => `l-gone-${String(index)}`)
        const facts = yield* makeRefusalFacts(spawner)({ repo, bookmarks })
        assert.strictEqual(facts.gone.size, 300)
        assert.strictEqual(facts.landed.size, 0)
        assert.deepStrictEqual(startedSince(), ['jj', 'git'])

        const unknown = yield* makeRefusalFacts(spawner)({ repo: '/', bookmarks })
        assert.deepStrictEqual([unknown.landed.size, unknown.gone.size], [0, 0])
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
        const placeOf = (names: ReadonlyArray<string>, lines: ReadonlyArray<string> = [], branch = 'main') =>
          placeOfChange({ spawner, repo, base: branch, names, open: lines })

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
})
