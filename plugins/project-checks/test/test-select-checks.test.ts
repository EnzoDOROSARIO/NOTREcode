import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { expect } from 'vitest'
import { checksSelect } from '../src/contracts.ts'
import { projectChecksPlugin } from '../src/index.ts'
import { moduleFile, useTestSelectFixture } from './test-select-fixture.ts'

/**
 * `test-select.ts` answers "which test files must run" from Vitest's own record of what each file loaded
 * (`experimental.recordDependencies`), and refuses that answer when the record cannot carry it: a toolchain file, a file
 * added or deleted, or no record at all.
 *
 * `jj` is real, because that is the tool's contract: `jj diff` names what changed. The record in the fixture's own
 * `node_modules/.vitest` is what the change is matched against; the cases write it in Vitest's format, which
 * `test-select-recording.test.ts` holds to a real run. The scratch repository, the record and the `selection` helper are in `test-select-fixture.ts`; this file is the `checks.select` operation concern.
 */

const { fixture } = useTestSelectFixture()

/** An exposure host: `tools.exposed` answers with what every other plugin contributes to it. */
const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** The workspace a real workspace plugin reports: one directory, the fixture's own `sub/` folder. */
const workspaceAt = (root: string) =>
  definePlugin({
    id: 'workspace-fixture',
    version: '1.0.0',
    operations: [workspaceRoot],
    setup: Effect.succeed([contribute(workspaceRoot).impl({ name: 'fixture', strength: 'default', run: () => Effect.succeed({ root }) })]),
  })

/**
 * One kernel per case on a temp SQLite file: the exposure host, a workspace rooted at `root`, and the plugin under
 * test. The thread's workspace is deliberately a subfolder of the checkout, so the operation has to resolve the
 * checkout itself rather than assume its cwd is the root.
 */
const withKernel = <A, E>(root: string, body: (kernel: KernelShape) => Effect.Effect<A, E, Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-select-' })
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, workspaceAt(root), projectChecksPlugin({})])
      return yield* body(kernel)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'select.db') })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('checks.select', () => {
  it.live(
    'answers from a folder inside the checkout, and names the checkout and the base it read',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Record the base fixture, then change one module: the answer names the checkout, the base and the change it read.
        yield* fixture.write('sub/.keep', '')
        yield* fixture.next
        yield* fixture.recorded()
        yield* fixture.next
        // `a` is the module exactly one recorded file loads, so one file is the whole answer.
        yield* fixture.write('a.ts', moduleFile('a', 21))
        const answer = yield* withKernel(path.join(fixture.root, 'sub'), kernel => kernel.invoke(checksSelect, {}))
        expect(answer).toStrictEqual({
          root: yield* fs.realPath(fixture.root),
          base: '@-',
          changed: ['a.ts'],
          selection: { _tag: 'Selected', files: ['a.test.ts'], recorded: 1, unrecorded: [], why: { 'a.test.ts': ['imports a.ts'] } },
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  it.live(
    'is exposed as one tool entry, which is what generates the agent tool, the MCP tool and `notre checks select`',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        yield* fixture.write('sub/.keep', '')
        const exposed = yield* withKernel(path.join(fixture.root, 'sub'), kernel => kernel.invoke(toolsExposed, {}))
        const entry = exposed.find(each => each._tag === 'Tool' && each.operation === checksSelect.id)
        expect(entry, 'a Tool entry for checks.select').toBeDefined()
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'refuses a folder outside any checkout, with the hint that names the recovery',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: 'not-a-checkout-' })
        yield* fixture.write('sub/.keep', '')
        const error = yield* withKernel(path.join(fixture.root, 'sub'), kernel => Effect.flip(kernel.invoke(checksSelect, { directory: outside })))
        expect(error._tag).toBe('TestSelectFailed')
        expect(error.hint).toContain('inside the repository')
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
