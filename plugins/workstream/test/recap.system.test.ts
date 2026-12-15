import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { workstreamChangelog, workstreamCheck, workstreamRecap } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * The recap and the changelog as operations over a real jj repository (cross-process: the plugin reads jj itself): one
 * command each, from the same landed trailers and work files, and the check the lander shares.
 */

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const scratchRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.makeTempDirectoryScoped()
  const config = path.join(root, '..', `${path.basename(root)}-jj.toml`)
  yield* fs.writeFileString(config, 'user.name = "Test"\nuser.email = "test@example.invalid"\n')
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
  const write = (name: string, lines: ReadonlyArray<string>) =>
    Effect.flatMap(fs.makeDirectory(path.join(root, 'plans'), { recursive: true }), () => fs.writeFileString(path.join(root, 'plans', name), lines.join('\n')))
  yield* jj('git', 'init')
  yield* write('web.md', ['---', 'work: workstream', 'id: ws000001', 'audience: user', '---', '# Web parity'])
  yield* write('files.md', [
    '---',
    'work: plan',
    'id: pn000001',
    'workstream: ws000001',
    '---',
    '# Files panel',
    '- [ ] Highlight ^aaaa0001',
    '- [ ] Edit ^aaaa0002',
  ])
  yield* jj('commit', '-m', 'docs: the files plan')
  yield* jj('bookmark', 'create', 'base', '-r', '@-')
  yield* jj('commit', '-m', 'feat: highlight\n\nWork-Done: aaaa0001\nChangelog: Files highlights the lines a change touched.')
  yield* jj('commit', '-m', 'feat: half of edit\n\nWork-Item: aaaa0002')
  yield* jj('commit', '-m', 'chore: tidy')
  yield* jj('bookmark', 'create', 'main', '-r', '@-')
  const linked = yield* jj('log', '--no-graph', '-r', 'main-', '-T', 'commit_id')
  const tidy = yield* jj('log', '--no-graph', '-r', 'main', '-T', 'commit_id')
  const highlight = yield* jj('log', '--no-graph', '-r', 'main--', '-T', 'commit_id')
  yield* jj('commit', '-m', 'feat: not landed\n\nWork-Item: zzzz0009')

  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db'), linked, tidy, highlight }
})

describe('workstream recap and changelog over jj', () => {
  it.effect('computes the recap and the changelog of a window from trailers, and the check names an unknown id about to land', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([exposureBase, workstreamPlugin()])
        const recap = yield* kernel.invoke(workstreamRecap, { root: scratch.root, from: 'base', to: 'main' })
        assert.strictEqual(recap.to, scratch.tidy)
        assert.deepStrictEqual(
          recap.items.map(item => [item.id, item.state, item.workstreamTitle, item.planTitle, item.revisions]),
          [
            ['aaaa0001', 'done', 'Web parity', 'Files panel', [scratch.highlight]],
            ['aaaa0002', 'partial', 'Web parity', 'Files panel', [scratch.linked]],
          ],
        )
        assert.deepStrictEqual(recap.unattributed, [scratch.tidy])
        const again = yield* kernel.invoke(workstreamRecap, { root: scratch.root, from: 'base', to: 'main' })
        assert.strictEqual(JSON.stringify(again), JSON.stringify(recap), 'the same tips give the same bytes')

        const changelog = yield* kernel.invoke(workstreamChangelog, { root: scratch.root, from: 'base', to: 'main' })
        assert.deepStrictEqual(
          changelog.lines.map(line => [line.text, line.source, line.items]),
          [
            ['Files highlights the lines a change touched.', 'trailer', ['aaaa0001']],
            ['half of edit', 'subject', ['aaaa0002']],
          ],
        )
        assert.deepStrictEqual(changelog.missing, [scratch.linked, scratch.tidy])

        const check = yield* kernel.invoke(workstreamCheck, { root: scratch.root })
        assert.strictEqual(check.files, 2)
        assert.deepStrictEqual(
          check.issues.filter(issue => issue.severity === 'error').map(issue => [issue.rule, issue.message.split(' ')[0]]),
          [['unknown-id', 'zzzz0009']],
        )
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
