import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { local } from '@notrecode/runtime'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsCreate } from '@notrecode/threads/contracts'
import { ConfigProvider, Deferred, Effect, FileSystem, Layer, Path, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { delegationThreadSubagents } from '../src/contracts.ts'
import { delegationPlugin } from '../src/plugin.ts'

const reads = {
  byParent: /^SELECT .* FROM delegations WHERE parent_thread = \? ORDER BY created_at, child_thread$/su,
  stalled: /^SELECT .* FROM delegations WHERE reported_at IS NULL AND stalled_at IS NULL/su,
  limits: /^SELECT .* FROM delegations\s+WHERE resolved_at IS NULL ORDER BY/su,
}

/** Settles each of `reads` with the statement the plugin sent for it. */
const recording = Effect.gen(function* () {
  const sent = { byParent: yield* Deferred.make<string>(), stalled: yield* Deferred.make<string>(), limits: yield* Deferred.make<string>() }
  const tracer = Tracer.make({
    span: options => {
      const span = new Tracer.NativeSpan(options)
      const attribute = span.attribute.bind(span)
      span.attribute = (key, value) => {
        const statement = key === 'db.query.text' ? String(value) : ''
        for (const name of ['byParent', 'stalled', 'limits'] as const)
          if (reads[name].test(statement)) Deferred.doneUnsafe(sent[name], Effect.succeed(statement))
        attribute(key, value)
      }

      return span
    },
  })

  return { sent, tracer }
})

// 2026-12-24, live, 33 minutes: these three took 9.9 s, walking through every task text for a few short fields.
describe('the reads of delegations that run all the time', () => {
  it.live(
    'answer from the index alone, without opening a row and its task text',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-delegations-plan-' })
        const { sent, tracer } = yield* recording
        const runtime = local({
          project: null,
          pluginLoad: 'off',
          builtins: distribution => distribution.filter(entry => ['threads', 'runs', 'usage', 'catch-up', 'triggers'].includes(entry.id)),
          plugins: [delegationPlugin({ limitResume: { checkEveryMillis: 20 } })],
        })
        const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
        const statements = yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'lead' })
          yield* kernel.invoke(delegationThreadSubagents, { threadId: thread.id })

          return yield* Effect.all({ byParent: Deferred.await(sent.byParent), stalled: Deferred.await(sent.stalled), limits: Deferred.await(sent.limits) })
        }).pipe(
          Effect.provideService(CurrentInvocation, human('alice', { correlationId: 'test' })),
          Effect.provide(runtime.pipe(Layer.provide(environment))),
          Effect.provideService(Tracer.Tracer, tracer),
        )
        const plans = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const planOf = (statement: string) =>
            sql
              .unsafe<{ readonly detail: string }>(
                `EXPLAIN QUERY PLAN ${statement}`,
                Array.from({ length: statement.split('?').length - 1 }, () => 'th-1'),
              )
              .pipe(Effect.map(rows => rows[0]?.detail))

          return yield* Effect.all({ byParent: planOf(statements.byParent), stalled: planOf(statements.stalled), limits: planOf(statements.limits) })
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(home, 'data', 'notrecode.sqlite') })))
        assert.deepStrictEqual(plans, {
          byParent: 'SEARCH delegations USING COVERING INDEX delegations_facts (parent_thread=?)',
          stalled: 'SCAN delegations USING COVERING INDEX delegations_facts',
          limits: 'SCAN delegations USING COVERING INDEX delegations_facts',
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime.
    15_000,
  )
})
