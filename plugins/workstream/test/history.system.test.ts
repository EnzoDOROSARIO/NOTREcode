import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { workstreamHistory } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * A work file edited by hand never passes through an operation, so `workstream.history` also reads the trunk commits
 * that touched the work files (cross-process: the plugin reads jj itself): each one's added, moved, reworded and
 * dropped lines, marked as read from that commit with its author.
 */

const scratchRepository = Effect.gen(function* () {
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
  yield* jj('bookmark', 'create', 'main', '-r', '@-')
  const last = yield* jj('log', '--no-graph', '-r', 'main', '-T', 'commit_id')
  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db'), last }
})

describe('workstream history from trunk commits', () => {
  it.effect('reads added, moved, reworded and dropped lines from each commit, newest first, with the commit and its author', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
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
})
