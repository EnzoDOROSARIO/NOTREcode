import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, invoke, makeKernel, Verdict } from '@maocode/kernel'
import { activity, runKind, runsPlugin, runsStart } from '@maocode/runs'
import { Effect, Layer, Schema } from 'effect'
import { decisionRing, makeDecisionsPlugin, memoryUsageStore, runsInspect, usagePlugin } from '../src/index.ts'
import { makeTracingPlugin } from '../src/tracing-entry.ts'
import { asBuilder, chatInvoke, chatPlugin } from './fixtures.ts'

/** Run kind `inspect.chat`: one journaled activity that asks the scripted model (which records usage) behind a guard. */
const chatRun = definePlugin({
  id: 'chat-run',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(chatInvoke).admit({ name: 'gate', guard: () => Effect.succeed(Verdict.allow) }),
    ...runKind({
      kind: 'inspect.chat',
      description: 'Asks the scripted model once.',
      input: Schema.Struct({ prompt: Schema.String }),
      output: Schema.Struct({ answer: Schema.String }),
      run: input =>
        Effect.map(activity('ask', invoke(chatInvoke, { prompt: input.prompt, costMicros: 7 }).pipe(Effect.orDie), { output: Schema.String }), answer => ({
          answer,
        })),
    }),
  ]),
})

const plugins = [makeTracingPlugin({ store: {} }), runsPlugin(), usagePlugin, makeDecisionsPlugin({ allowed: { sampleRate: 1 } }), chatPlugin, chatRun]

describe('runs.inspect', () => {
  it.effect('joins the run journal, the span trees that drove it, the verdicts they met and the usage they recorded', () =>
    Effect.gen(function* () {
      const runId = yield* Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* makeKernel(plugins)
          const run = yield* kernel.invoke(runsStart, { kind: 'inspect.chat', input: { prompt: 'hello' }, threadId: 'th-1' }).pipe(asBuilder)
          return run.runId
        }),
      )
      const kernel = yield* makeKernel(plugins)
      const inspection = yield* kernel.invoke(runsInspect, { runId }).pipe(asBuilder)
      assert.deepStrictEqual(inspection.missing, [])
      assert.include(inspection.run, { runId, kind: 'inspect.chat', state: 'completed', threadId: 'th-1' })
      assert.isNotNull(inspection.run.planIdentity)
      assert.isTrue(inspection.timeline.some(entry => entry.kind === 'activity' && entry.name === 'ask'))
      const names = inspection.traces.flatMap(trace => trace.tree.map(span => `${span.indent}${span.name}`))
      assert.deepStrictEqual(names, [
        'op runs.start',
        '  run start',
        '    op runs.kinds',
        '    op runs.drive',
        '      run drive',
        '        op runs.body',
        '          run activity',
        '            op chat.invoke',
        '              op usage.record',
      ])
      assert.deepStrictEqual(
        inspection.traces.map(trace => trace.runId),
        [runId],
      )
      assert.deepStrictEqual(
        inspection.decisions.map(entry => [entry.operationId, entry.contribution, entry.verdict._tag]),
        [
          // `runs.start` carries the kind's grant guard, so every start records its verdict in the run's span tree.
          ['runs.start', 'runs/granted-kind', 'Allow'],
          ['chat.invoke', 'chat-run/gate', 'Allow'],
        ],
      )
      assert.deepStrictEqual(
        inspection.usage?.map(group => [group.key, group.calls, group.costMicros]),
        [['scripted-1', 1, 7]],
      )
    }).pipe(Effect.provide(Layer.mergeAll(memoryUsageStore, decisionRing(), SqliteClient.layer({ filename: ':memory:' })))),
  )

  it.effect('an unavailable peer reads as the plugin to turn on', () =>
    Effect.gen(function* () {
      const runId = yield* Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* makeKernel(plugins)
          const run = yield* kernel.invoke(runsStart, { kind: 'inspect.chat', input: { prompt: 'hello' }, threadId: 'th-1' }).pipe(asBuilder)
          return run.runId
        }),
      )
      const kernel = yield* makeKernel([makeTracingPlugin({ store: {} }), runsPlugin(), usagePlugin, chatPlugin, chatRun])
      const inspection = yield* kernel.invoke(runsInspect, { runId }).pipe(asBuilder)
      assert.include(inspection.missing, 'decisions is off: mao plugins enable decisions')
      assert.isFalse(inspection.missing.some(entry => entry.includes('ResolutionError')))
    }).pipe(Effect.provide(Layer.mergeAll(memoryUsageStore, decisionRing(), SqliteClient.layer({ filename: ':memory:' })))),
  )

  it.effect('a run nobody traced still answers, saying what is missing', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeTracingPlugin({ store: {} })])
      const inspection = yield* kernel.invoke(runsInspect, { runId: 'run-nope' })
      assert.deepStrictEqual(inspection.traces, [])
      assert.strictEqual(inspection.run.state, 'unknown')
      assert.lengthOf(inspection.missing, 3)
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )
})
