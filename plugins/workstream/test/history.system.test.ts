import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { workstreamHistory } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * A work file edited by hand never passes through an operation, so `workstream.history` also reads the trunk commits
 * that touched the work files (cross-process: the plugin reads jj itself): each one's added, moved, reworded and
 * dropped lines, marked as read from that commit with its author.
 */

const scratchRepository = (extra = 0) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const root = yield* fs.makeTempDirectoryScoped()
    const config = path.join(root, '..', `${path.basename(root)}-jj.toml`)
    yield* fs.writeFileString(config, 'user.name = "Ada"\nuser.email = "ada@example.invalid"\n')
    const jj = (...args: ReadonlyArray<string>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make('jj', args, { cwd: root, stdin: 'ignore', env: { JJ_CONFIG: config }, extendEnv: true }))
          const [stdout] = yield* Effect.all([Stream.decodeText(handle.stdout).pipe(Stream.mkString), Stream.decodeText(handle.stderr).pipe(Stream.mkString)], {
            concurrency: 2,
          })
          assert.strictEqual(Number(yield* handle.exitCode), 0, `jj ${args.join(' ')}`)

          return stdout.trim()
        }),
      )
    const plan = (items: ReadonlyArray<string>) =>
      Effect.flatMap(fs.makeDirectory(path.join(root, 'plans'), { recursive: true }), () =>
        fs.writeFileString(path.join(root, 'plans', 'files.md'), ['---', 'work: workstream', 'id: ws000001', '---', '# Files panel', ...items].join('\n')),
      )
    yield* jj('git', 'init')
    // The plugin's own jj reads the repository's config, not this test's: trunk() is `main` there, as on a fork with no remote.
    yield* jj('config', 'set', '--repo', 'revset-aliases."trunk()"', 'main')
    yield* plan(['- [ ] **IN FLIGHT** Highlight ^aaaa0001', '- [ ] Edit in place ^aaaa0002'])
    yield* jj('commit', '-m', 'docs: the files plan')
    yield* plan(['- [x] **LANDED** Highlight ^aaaa0001', '- [ ] Edit lines in place ^aaaa0002'])
    yield* jj('commit', '-m', 'docs: highlight landed')
    yield* plan(['- [x] **LANDED** Highlight ^aaaa0001', '- [ ] Preview ^aaaa0003'])
    yield* jj('commit', '-m', 'docs: drop edit, add preview')
    yield* jj('bookmark', 'set', 'main', '-r', '@-')
    // `extra` more commits, one added item each, so a test can ask what a default page walks.
    for (let index = 1; index <= extra; index += 1) {
      yield* plan([
        '- [x] **LANDED** Highlight ^aaaa0001',
        '- [ ] Preview ^aaaa0003',
        `- [ ] Item number ${String(index)} ^bbbb${String(index).padStart(4, '0')}`,
      ])
      yield* jj('commit', '-m', `docs: item ${String(index)}`)
      yield* jj('bookmark', 'set', 'main', '-r', '@-')
    }
    const last = yield* jj('log', '--no-graph', '-r', 'main', '-T', 'commit_id')

    return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db'), last, commits: 3 + extra }
  })

describe('workstream history from trunk commits', () => {
  it.effect('reads added, moved, reworded and dropped lines from each commit, newest first, with the commit and its author', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository()
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const history = yield* kernel.invoke(workstreamHistory, { root: scratch.root, since: 0 })
        assert.deepStrictEqual(
          history.entries.map(entry => `${entry.commit?.title} ${entry.item}.${entry.field} ${entry.before} → ${entry.after}`),
          [
            'docs: drop edit, add preview aaaa0002.removed Edit lines in place → null',
            'docs: drop edit, add preview aaaa0003.created null → Preview',
            'docs: highlight landed aaaa0001.status In flight → Landed',
            'docs: highlight landed aaaa0001.done no → yes',
            'docs: highlight landed aaaa0002.text Edit in place → Edit lines in place',
            'docs: the files plan aaaa0001.created null → Highlight',
            'docs: the files plan aaaa0002.created null → Edit in place',
          ],
        )
        const first = history.entries[0]
        assert.strictEqual(first?.source, 'commit')
        assert.strictEqual(first?.commit?.id, scratch.last)
        assert.deepStrictEqual(first?.actor, { kind: 'commit', id: 'ada@example.invalid', name: 'Ada', onBehalfOf: null })
        const one = yield* kernel.invoke(workstreamHistory, { root: scratch.root, since: 0, item: 'aaaa0002' })
        assert.strictEqual(one.entries.length, 3)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect(
    'walks the newest 25 commits by default and the whole window only when asked',
    () =>
      Effect.gen(function* () {
        const scratch = yield* scratchRepository(26)
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([workstreamPlugin()])
          const page = yield* kernel.invoke(workstreamHistory, { root: scratch.root, since: 0 })
          assert.isAtMost(page.commits, 25, 'a page never pays for the whole week of `jj log --git`')
          assert.isBelow(page.commits, scratch.commits, 'the page walks less than the window holds')
          assert.isAtMost(page.entries.length, 15)
          assert.isAbove(page.more, 0, 'the footer counts what the page left out')
          assert.strictEqual(page.more, page.total - page.entries.length)
          assert.isTrue(
            page.entries.some(entry => entry.title?.startsWith('Item number')),
            "a live item's row names its words, not its handle",
          )
          const all = yield* kernel.invoke(workstreamHistory, { root: scratch.root, since: 0, all: true })
          assert.strictEqual(all.commits, scratch.commits, '`all` walks every trunk commit in the window')
          assert.strictEqual(all.more, 0, '`all` returns its whole page')
          assert.isTrue(
            page.entries.every(entry => all.entries.some(each => each.id === entry.id)),
            'the default page is a page of `all`',
          )
          assert.isTrue(
            all.entries.some(entry => entry.title === 'Item number 26'),
            '`all` reaches the oldest commit the page left out',
          )
          assert.isTrue(
            all.entries.filter(entry => entry.item === 'aaaa0002').every(entry => entry.title === 'Edit in place' || entry.title === 'Edit lines in place'),
            'an item the work files no longer hold reads the words the commit added or dropped',
          )
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
