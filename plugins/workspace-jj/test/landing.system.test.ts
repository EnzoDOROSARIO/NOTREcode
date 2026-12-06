import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { workspacesCreate, workspacesLandAll, workspacesLanding, workspacesSnapshot } from '../src/contracts.ts'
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
        const { root } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const work = (thread: string, file: string, message?: string) =>
          Effect.gen(function* () {
            const workspace = yield* kernel.invoke(workspacesCreate, { thread, project: root })
            if (file !== '') yield* fs.writeFileString(path.join(workspace.path, file), `${thread}\n`)
            if (message !== undefined) yield* kernel.invoke(workspacesSnapshot, { thread, message })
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
})
