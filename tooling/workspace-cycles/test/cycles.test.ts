import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { type PackageManifest, WorkspaceGraph } from '../cycles.ts'

const manifest = (name: string, fields: Omit<PackageManifest, 'name'> = {}): PackageManifest => ({ name, ...fields })

describe('workspace cycles', () => {
  it('a devDependency closes a cycle like a dependency, and the path names its field', () => {
    const cycles = WorkspaceGraph.cycles(
      WorkspaceGraph.edges([
        manifest('@x/compute', { devDependencies: { '@x/compute-ssh': 'workspace:*' } }),
        manifest('@x/compute-ssh', { dependencies: { '@x/compute': 'workspace:*', effect: '4.1.5' } }),
        manifest('@x/leaf'),
      ]),
    )
    assert.deepStrictEqual(
      cycles.map(cycle => cycle.members),
      [['@x/compute', '@x/compute-ssh']],
    )
    assert.strictEqual(WorkspaceGraph.describe(cycles[0] ?? { members: [], path: [] }), '@x/compute → (devDependencies) @x/compute-ssh → @x/compute')
  })

  it('reports every package of a tangle, not only the shortest loop', () => {
    const cycles = WorkspaceGraph.cycles(
      WorkspaceGraph.edges([
        manifest('@x/a', { dependencies: { '@x/b': 'workspace:*' } }),
        manifest('@x/b', { dependencies: { '@x/a': 'workspace:*', '@x/c': 'workspace:*' } }),
        manifest('@x/c', { devDependencies: { '@x/a': 'workspace:*' } }),
      ]),
    )
    assert.deepStrictEqual(cycles[0]?.members, ['@x/a', '@x/b', '@x/c'])
    assert.include(WorkspaceGraph.describe(cycles[0] ?? { members: [], path: [] }), 'one of 3 packages')
  })

  it('a dependency graph without a loop, external packages and self-references included, has no cycle', () => {
    const edges = WorkspaceGraph.edges([
      manifest('@x/app', { dependencies: { '@x/lib': 'workspace:*', effect: '4.1.5' } }),
      manifest('@x/lib', { peerDependencies: { '@x/lib': 'workspace:*' } }),
      manifest('@x/lib-test', { devDependencies: { '@x/lib': 'workspace:*', '@x/app': 'workspace:*' } }),
    ])
    assert.strictEqual(edges.length, 3)
    assert.deepStrictEqual(WorkspaceGraph.cycles(edges), [])
  })

  it.effect('this repository’s workspace has no dependency cycle', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const manifests = yield* WorkspaceGraph.load(path.resolve(import.meta.dirname, '../../..'))
      assert.isAbove(manifests.length, 60)
      assert.deepStrictEqual(WorkspaceGraph.cycles(WorkspaceGraph.edges(manifests)).map(WorkspaceGraph.describe), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
