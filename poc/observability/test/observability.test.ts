import { assert, describe, it } from '@effect/vitest'
import { type Decision, DecisionLog, makeKernel, withInvocation } from '@maocode/kernel'
import { Effect, Tracer } from 'effect'
import { modelsInvoke, modelsPlugin, usageReport } from '../src/models.ts'
import { tracingPlugin } from '../src/tracing.ts'

const recordingTracer = () => {
  const spans: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span: options => {
      const span = new Tracer.NativeSpan(options)
      spans.push(span)
      return span
    },
  })
  return { spans, tracer }
}

const asAgent = withInvocation({ participant: { id: 'agent:builder', kind: 'agent' }, scope: { project: 'maocode', thread: 'th-1' }, correlationId: 'turn-42' })

describe('observability', () => {
  it.live('explains which provider ran, why it fell back, who paid and why a call was refused', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const decisions: Array<Decision> = []
      const kernel = yield* makeKernel([tracingPlugin, modelsPlugin({ unavailable: new Set(['primary']), budgetMicros: 150 })])
      const call = kernel
        .invoke(modelsInvoke, { model: 'claude-opus', prompt: 'summarize the plan' })
        .pipe(asAgent, Effect.provideService(Tracer.Tracer, tracer), Effect.provideService(DecisionLog, { record: decision => decisions.push(decision) }))

      const result = yield* call
      assert.strictEqual(result.provider, 'fallback')

      const span = spans.find(entry => entry.name === 'op models.invoke')
      assert.strictEqual(span?.attributes.get('participant.id'), 'agent:builder')
      assert.strictEqual(span?.attributes.get('scope.thread'), 'th-1')
      assert.strictEqual(span?.attributes.get('correlation.id'), 'turn-42')
      assert.strictEqual(span?.attributes.get('fallback.from'), 'primary')
      assert.strictEqual(span?.attributes.get('fallback.reason'), 'rate limited')
      assert.strictEqual(span?.attributes.get('model.provider'), 'fallback')

      const usage = yield* kernel.invoke(usageReport, { participant: 'agent:builder' }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.strictEqual(usage.calls, 1)
      assert.isAbove(usage.costMicros, 0)

      let refused = yield* Effect.flip(call)
      while (refused._tag !== 'OperationDenied') refused = yield* Effect.flip(call)
      assert.match(refused.reason, /budget/)
      assert.deepStrictEqual(decisions.at(-1)?.contribution, 'models/budget')

      const plan = yield* kernel.explain(modelsInvoke)
      assert.deepStrictEqual(
        plan.steps.map(step => `${step.phase}:${step.contribution}`),
        ['admit:models/budget', 'around:tracing/span', 'impl:models/primary-with-fallback', 'finalize:models/meter'],
      )
      assert.isFalse(plan.direct)
    }),
  )

  it.live('a pinned call is traced with the plan identity that served it', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* makeKernel([tracingPlugin, modelsPlugin({ unavailable: new Set(), budgetMicros: 1_000_000 })])
      const pin = yield* kernel.pin
      yield* kernel.invoke(usageReport, { participant: 'p' }, { pin }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      yield* kernel.invoke(usageReport, { participant: 'p' }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.deepStrictEqual(
        spans.map(span => span.attributes.get('plan.identity')),
        [pin.identity, undefined],
      )
      yield* pin.release
    }),
  )

  it.live('tracing is opt-in: without the plugin the same operation compiles to its implementation', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([modelsPlugin({ unavailable: new Set(), budgetMicros: 1_000_000 })])
      const plan = yield* kernel.explain(usageReport)
      assert.isTrue(plan.direct)
      const traced = yield* makeKernel([tracingPlugin, modelsPlugin({ unavailable: new Set(), budgetMicros: 1_000_000 })])
      const tracedPlan = yield* traced.explain(usageReport)
      assert.deepStrictEqual(
        tracedPlan.steps.map(step => step.contribution),
        ['tracing/span', 'models/totals'],
      )
    }),
  )
})
