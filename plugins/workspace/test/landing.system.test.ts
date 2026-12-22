import { assert, describe, it } from '@effect/vitest'
import { runsPlugin } from '@notrecode/runs'
import { Effect, FileSystem, Path } from 'effect'
import { integrationsList } from '../../integration-queue/src/contracts.ts'
import { integrationQueuePlugin } from '../../integration-queue/src/index.ts'
import {
  workspacesAutoLand,
  workspacesCreate,
  workspacesLandAll,
  workspacesLanding,
  workspacesLandReady,
  workspacesRevision,
  workspacesSnapshot,
} from '../src/contracts.ts'
import { initRepo, services, workspaceKernel } from './harness.ts'

/**
 * The landing board on real jj workspaces (owner round 50, after DSH's Workspaces page): one project section with its
 * counts, one state per workspace, how far main moved past each, and a project's Land all — which lands nothing until
 * it is confirmed, then lands every ready workspace one after the other.
 */
describe('workspaces.landing and workspaces.landAll', () => {
  it.live(
    'groups a project’s workspaces by state, counts them, and Land all lands only the ready ones once confirmed',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const work = (thread: string, file: string, message?: string) =>
          Effect.gen(function* () {
            const workspace = yield* kernel.invoke(workspacesCreate, { thread, project: root })
            if (file !== '') yield* fs.writeFileString(path.join(workspace.path, file), `${thread}\n`)
            // The board reads what jj last recorded; the agent's own next jj command records an edit.
            if (message === undefined) yield* jj.text(['status'], { cwd: workspace.path })
            else yield* kernel.invoke(workspacesSnapshot, { thread, message })
          })
        yield* work('alpha', 'alpha.txt', 'feat: alpha')
        yield* work('delta', 'delta.txt', 'feat: delta')
        yield* work('bravo', 'bravo.txt')
        yield* work('charlie', '')

        const before = yield* kernel.invoke(workspacesLanding, {})
        assert.strictEqual(before.activity, 'unknown', 'no runs or questions plugin: a working thread could read as ready')
        assert.strictEqual(before.projects.length, 1)
        const [project] = before.projects
        assert.strictEqual(project?.name, path.basename(root))
        assert.deepStrictEqual(project?.counts, { needsYou: 1, ready: 2, blocked: 0, stale: 0, clean: 1 })
        // Needs you first, nothing to land last; the two ready ones may share a committer second, so their order is free.
        const rows = project?.rows.map(row => [row.thread, row.state, row.pending, row.behind]) ?? []
        assert.deepStrictEqual(rows[0], ['bravo', 'needs-you', 1, 0])
        assert.deepStrictEqual(rows.slice(1, 3).toSorted(), [
          ['alpha', 'ready', 1, 0],
          ['delta', 'ready', 1, 0],
        ])
        assert.deepStrictEqual(rows[3], ['charlie', 'clean', 0, 0])
        assert.strictEqual(project?.rows.find(row => row.thread === 'bravo')?.reason, '1 revision needs a description')

        const plan = yield* kernel.invoke(workspacesLandAll, { project: root })
        assert.deepStrictEqual(plan.outcomes.map(outcome => [outcome.thread, outcome.outcome]).toSorted(), [
          ['alpha', 'planned'],
          ['delta', 'planned'],
        ])
        assert.strictEqual((yield* kernel.invoke(workspacesLanding, {})).projects[0]?.counts.ready, 2, 'a plan lands nothing')

        const landed = yield* kernel.invoke(workspacesLandAll, { project: root, confirm: true })
        assert.deepStrictEqual(landed.outcomes.map(outcome => [outcome.thread, outcome.outcome]).toSorted(), [
          ['alpha', 'landed'],
          ['delta', 'landed'],
        ])
        const after = (yield* kernel.invoke(workspacesLanding, {})).projects[0]
        assert.deepStrictEqual(after?.counts, { needsYou: 1, ready: 0, blocked: 0, stale: 0, clean: 3 })
        assert.strictEqual(after?.rows.find(row => row.thread === 'bravo')?.behind, 2, 'main moved past the work left behind')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  /**
   * Owner r70 #2: the Workspaces panel never left its skeleton on the live install (127 workspaces). The trace showed
   * every row's `jj log` snapshotting that workspace's working copy: a read that wrote one jj operation per workspace,
   * each waiting on the repository's lock while any one busy working copy was scanned. A board read changes nothing.
   */
  it.live(
    'reading the board never snapshots a working copy, so it writes no jj operation',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'busy', project: root })
        yield* fs.writeFileString(path.join(workspace.path, 'mid-turn.txt'), 'an edit no jj command recorded yet\n')
        const operations = jj.text(['op', 'log', '--no-graph', '--ignore-working-copy', '-T', 'id ++ "\\n"'], { cwd: root })
        const before = yield* operations
        const board = yield* kernel.invoke(workspacesLanding, {})
        assert.strictEqual(board.projects[0]?.rows[0]?.thread, 'busy')
        assert.strictEqual(yield* operations, before)
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'Auto queues a ready workspace for landing only when its project has Auto on and the passed checks covered its current commit',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* workspaceKernel({ plugins: [runsPlugin(), integrationQueuePlugin({ paused: true })] })
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const ready = yield* kernel.invoke(workspacesCreate, { thread: 'ready', project: root })
        yield* fs.writeFileString(path.join(ready.path, 'ready.txt'), 'ready\n')
        yield* kernel.invoke(workspacesSnapshot, { thread: 'ready', message: 'feat: ready' })
        const wip = yield* kernel.invoke(workspacesCreate, { thread: 'wip', project: root })
        yield* fs.writeFileString(path.join(wip.path, 'wip.txt'), 'wip\n')
        const commitOf = (thread: string) => Effect.map(kernel.invoke(workspacesRevision, { thread }), revision => revision.commitId)

        const off = yield* kernel.invoke(workspacesLandReady, { thread: 'ready', checkedCommit: yield* commitOf('ready') })
        assert.deepStrictEqual(off.outcome, 'skipped', 'Auto is off by default')
        assert.isFalse((yield* kernel.invoke(workspacesLanding, {})).projects[0]?.autoLand)

        yield* kernel.invoke(workspacesAutoLand, { project: root, enabled: true })
        assert.isTrue((yield* kernel.invoke(workspacesLanding, {})).projects[0]?.autoLand)
        const stale = yield* kernel.invoke(workspacesLandReady, { thread: 'ready', checkedCommit: 'not-the-current-commit' })
        assert.strictEqual(stale.outcome, 'skipped', 'checks that covered another commit never land it')
        const undescribed = yield* kernel.invoke(workspacesLandReady, { thread: 'wip', checkedCommit: yield* commitOf('wip') })
        assert.deepStrictEqual(undescribed, { outcome: 'skipped', note: '1 revision needs a description' })

        const landed = yield* kernel.invoke(workspacesLandReady, { thread: 'ready', checkedCommit: yield* commitOf('ready') })
        assert.strictEqual(landed.outcome, 'queued', landed.note)
        const entries = yield* kernel.invoke(integrationsList, { thread: 'ready' })
        assert.lengthOf(entries, 1)
        assert.strictEqual(entries[0]?.status, 'queued')

        yield* kernel.invoke(workspacesAutoLand, { project: root, enabled: false })
        assert.isFalse((yield* kernel.invoke(workspacesLanding, {})).projects[0]?.autoLand)
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
