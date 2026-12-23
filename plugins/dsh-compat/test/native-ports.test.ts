import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentPlanPlugin, operations as agentPlanOperations } from '@notrecode/agent-plan'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent as agentCaller } from '@notrecode/kernel-test/invocation'
import { operations as policiesOperations, policiesCheck, policiesPlugin } from '@notrecode/policies'
import { operations as referencesOperations, referencesPlugin } from '@notrecode/references'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { DshNaming } from '../src/naming.ts'

/**
 * plans/22-dsh-ports.md: the DSH plugins ported natively stay importable through dsh-compat. The import names
 * everything `dsh-<package>` (DshNaming), the ports use their own ids, so both can load in one installation.
 */
const ported = [
  { packageName: '@dshfiles/policies', native: { plugin: 'policies', operations: policiesOperations }, tools: ['policies_list', 'policy_check'] },
  {
    packageName: '@dshfiles/references',
    native: { plugin: 'references', operations: referencesOperations },
    tools: ['references_list', 'reference_save', 'reference_remove', 'reference_attach', 'reference_detach'],
  },
  // agent-plan registers no tools upstream (settings and client only): the import is an empty plugin.
  { packageName: '@dshfiles/agent-plan', native: { plugin: 'agent-plan', operations: agentPlanOperations }, tools: [] },
] as const

/** What `dsh.import` installs for a package: an isolated plugin `dsh-<name>` with one operation per DSH tool. */
const compatStandIn = (entry: (typeof ported)[number]) => {
  const operations = entry.tools.map(tool =>
    defineOperation({
      id: DshNaming.operationIdOf({ packageName: entry.packageName, toolName: tool }),
      kind: 'query',
      input: Schema.Struct({}),
      output: Schema.Struct({ via: Schema.String }),
    }),
  )
  return {
    operations,
    plugin: definePlugin({
      id: DshNaming.pluginIdOf(entry.packageName),
      version: '0.1.0',
      operations,
      setup: Effect.succeed(operations.map(operation => contribute(operation).impl({ name: 'runner', run: () => Effect.succeed({ via: 'compat' }) }))),
    }),
  }
}

describe('native DSH ports beside their dsh-compat imports', () => {
  it('give every import a plugin id, operation ids, tool names and a CLI group of its own', () => {
    for (const entry of ported) {
      const compatPlugin = DshNaming.pluginIdOf(entry.packageName)
      assert.notStrictEqual(compatPlugin, entry.native.plugin)
      const nativeIds = new Set(entry.native.operations.map(operation => operation.id))
      const nativeTools = new Set(entry.native.operations.map(operation => DshNaming.toolNameOf(operation.id)))
      for (const tool of entry.tools) {
        const id = DshNaming.operationIdOf({ packageName: entry.packageName, toolName: tool })
        assert.isFalse(nativeIds.has(id), id)
        assert.isFalse(nativeTools.has(DshNaming.toolNameOf(id)), id)
        // The generated command group is the id's first segment: `notre dsh-policies …` vs `notre policies …`.
        assert.strictEqual(id.split('.')[0], compatPlugin)
      }
      for (const operation of entry.native.operations) assert.isFalse(operation.id.startsWith('dsh-'), operation.id)
    }
  })

  it.live('load together in one kernel, and a native policy also binds the imported tools', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-ports-' })
      yield* Effect.gen(function* () {
        const standIns = ported.map(compatStandIn)
        const kernel = yield* makeKernel([
          ...standIns.map(standIn => standIn.plugin),
          policiesPlugin({ rules: [{ name: 'no imported policy tools', tool: 'dsh-policies.*' }] }),
          referencesPlugin({ clonesDirectory: path.join(root, 'clones'), home: root }),
          agentPlanPlugin(),
        ])
        const [compatList] = standIns[0]?.operations ?? []
        assert.isDefined(compatList)
        if (compatList === undefined) return
        assert.deepStrictEqual(yield* kernel.invoke(compatList, {}), { via: 'compat' }, 'a person still reaches the import')
        const agent = agentCaller('agent:coder', { scope: { thread: 't1' }, correlationId: 't1' })
        const denied = yield* Effect.flip(kernel.invoke(compatList, {}).pipe(withInvocation(agent)))
        assert.strictEqual(denied._tag, 'OperationDenied')
        assert.deepInclude(yield* kernel.invoke(policiesCheck, { tool: 'dsh-policies_policiesList' }), { denied: true, rule: 'no imported policy tools' })
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(root, 'ports.db') })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
