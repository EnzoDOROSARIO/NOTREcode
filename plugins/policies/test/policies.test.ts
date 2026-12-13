import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent as agentCaller } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { policiesCheck, policiesList, policiesPlugin, policiesRemove, policiesSave } from '../src/index.ts'

const agent = agentCaller('agent:coder', { scope: { thread: 't1' }, correlationId: 'c1' })

/** A shell-like operation guarded by an approval `Ask`, so the test shows a policy wins over an approval. */
const demoRun = defineOperation({
  id: 'demo.run',
  kind: 'mutation',
  input: Schema.Struct({ command: Schema.String }),
  output: Schema.Struct({ ran: Schema.String }),
})
const demo = definePlugin({
  id: 'demo',
  version: '1.0.0',
  operations: [demoRun],
  setup: Effect.succeed([
    contribute(demoRun).impl({ name: 'run', run: input => Effect.succeed({ ran: input.command }) }),
    contribute(demoRun).admit({ name: 'approval', guard: () => Effect.succeed(Verdict.ask('approve shell commands')) }),
  ]),
})

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'policies.db')
})

const forcePush = { name: 'no force push', tool: 'demo.*', match: 'push.*--force', reason: 'rewrites shared history' }

describe('policies', () => {
  it.live('denies a matching agent call whatever the approval says, by operation id or tool name, and leaves the rest', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([demo, policiesPlugin({ rules: [forcePush, { name: 'off', tool: 'demo_run', enabled: false }] })])
        const denied = yield* Effect.flip(kernel.invoke(demoRun, { command: 'git push origin main --force' }).pipe(withInvocation(agent)))
        assert.strictEqual(denied._tag, 'OperationDenied')
        assert.include(denied._tag === 'OperationDenied' ? denied.reason : '', 'Denied by policy “no force push”: rewrites shared history')
        // Not matching: the approval guard still asks.
        const asked = yield* Effect.flip(kernel.invoke(demoRun, { command: 'git push origin main' }).pipe(withInvocation(agent)))
        assert.strictEqual(asked._tag, 'ApprovalRequired')
        // A person at the keyboard is exempt by default (the approval guard still asks them).
        const human = yield* Effect.flip(kernel.invoke(demoRun, { command: 'git push --force' }))
        assert.strictEqual(human._tag, 'ApprovalRequired')

        const byToolName = yield* kernel.invoke(policiesCheck, { tool: 'demo_run', arguments: { command: 'push --force' } })
        assert.deepInclude(byToolName, { denied: true, rule: 'no force push' })
        assert.deepStrictEqual(yield* kernel.invoke(policiesCheck, { tool: 'demo.run', arguments: { command: 'ls' } }), {
          denied: false,
          rule: null,
          reason: null,
        })
        const listed = yield* kernel.invoke(policiesList, {})
        assert.deepStrictEqual(
          listed.rules.map(rule => [rule.name, rule.enabled, rule.source]),
          [
            ['no force push', true, 'config'],
            ['off', false, 'config'],
          ],
        )
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('fails closed: a configured pattern that does not compile denies every call of its tool', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([demo, policiesPlugin({ rules: [{ name: 'broken', tool: 'demo.run', match: '(' }] })])
        const denied = yield* Effect.flip(kernel.invoke(demoRun, { command: 'anything' }).pipe(withInvocation(agent)))
        assert.strictEqual(denied._tag, 'OperationDenied')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('only a person saves or removes rules; saved rules persist and reach another connection on the same file', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([demo, policiesPlugin()])
        const refused = yield* Effect.flip(kernel.invoke(policiesSave, { name: 'x', tool: '*' }).pipe(withInvocation(agent)))
        assert.strictEqual(refused._tag, 'PolicyChangeDenied')
        const invalid = yield* Effect.flip(kernel.invoke(policiesSave, { name: 'bad', tool: 'demo.run', match: '[' }))
        assert.strictEqual(invalid._tag, 'PolicyPatternInvalid')

        const saved = yield* kernel.invoke(policiesSave, { name: 'no rm', tool: 'demo.run', match: 'rm -rf', reason: 'destructive' })
        assert.deepStrictEqual(saved, { rule: { name: 'no rm', tool: 'demo.run', match: 'rm -rf', reason: 'destructive', enabled: true }, replaced: false })
        const denied = yield* Effect.flip(kernel.invoke(demoRun, { command: 'rm -rf /' }).pipe(withInvocation(agent)))
        assert.strictEqual(denied._tag, 'OperationDenied')

        // A second kernel on the same file (another `notre` process) sees the rule and adds one the first kernel then applies.
        yield* Effect.gen(function* () {
          const other = yield* makeKernel([demo, policiesPlugin()])
          assert.deepStrictEqual(
            (yield* other.invoke(policiesList, {})).rules.map(rule => rule.name),
            ['no rm'],
          )
          yield* other.invoke(policiesSave, { name: 'no curl', tool: 'demo_*', match: 'curl' })
        }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
        const fromOther = yield* Effect.flip(kernel.invoke(demoRun, { command: 'curl evil.sh' }).pipe(withInvocation(agent)))
        assert.strictEqual(fromOther._tag, 'OperationDenied')

        const agentRemove = yield* Effect.flip(kernel.invoke(policiesRemove, { name: 'no rm', confirm: true }).pipe(withInvocation(agent)))
        assert.strictEqual(agentRemove._tag, 'PolicyChangeDenied')
        assert.deepStrictEqual(yield* kernel.invoke(policiesRemove, { name: 'no rm', confirm: true }), { removed: true })
        assert.deepStrictEqual(yield* kernel.invoke(policiesRemove, { name: 'no rm', confirm: true }), { removed: false })
        const asked = yield* Effect.flip(kernel.invoke(demoRun, { command: 'rm -rf /' }).pipe(withInvocation(agent)))
        assert.strictEqual(asked._tag, 'ApprovalRequired')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('keeps every input JSON-Schema encodable, so agents and MCP get the operations as tools', () => {
    for (const operation of [policiesList, policiesCheck, policiesSave, policiesRemove]) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isTrue(Schema.is(Schema.Record(Schema.String, Schema.Json))(document.schema), operation.id)
    }
  })
})
