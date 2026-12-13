import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Stream, Tracer } from 'effect'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { memoryUsageStore, tracingPlugin, usagePlugin } from '../src/index.ts'
import { asBuilder, chatInvoke, chatPlugin, chatStream, recordingTracer } from './fixtures.ts'

describe('tracingPlugin', () => {
  it.effect('wraps every operation, including nested ones, in a span with participant, scope and correlation', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* makeKernel([tracingPlugin, usagePlugin, chatPlugin])
      yield* kernel.invoke(chatInvoke, { prompt: 'hi', costMicros: 5 }).pipe(asBuilder, Effect.provideService(Tracer.Tracer, tracer))

      const chat = spans.find(span => span.name === 'op chat.invoke')
      const record = spans.find(span => span.name === 'op usage.record')
      assert.deepStrictEqual(Object.fromEntries(chat?.attributes ?? []), {
        'operation.id': 'chat.invoke',
        'participant.id': 'agent:builder',
        'participant.kind': 'agent',
        'correlation.id': 'turn-42',
        'scope.thread': 'th-1',
        'scope.project': 'notrecode',
      })
      assert.strictEqual(chat?.status, 'ok')
      assert.strictEqual(record?.parentSpanId, chat?.spanId)
      assert.strictEqual(record?.traceId, chat?.traceId)
    }).pipe(Effect.provide(memoryUsageStore)),
  )

  it.effect('records the principal a delegated participant acts for, and leaves it out when it acts for nobody', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* makeKernel([tracingPlugin, usagePlugin, chatPlugin])
      const delegated = withInvocation({
        participant: { id: 'agent:builder', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
        scope: { thread: 'th-1' },
        correlationId: 'turn-42',
      })
      yield* kernel.invoke(chatInvoke, { prompt: 'hi', costMicros: 5 }).pipe(delegated, Effect.provideService(Tracer.Tracer, tracer))
      yield* kernel.invoke(chatInvoke, { prompt: 'hi', costMicros: 5 }).pipe(asBuilder, Effect.provideService(Tracer.Tracer, tracer))

      assert.deepStrictEqual(
        spans.filter(span => span.name === 'op chat.invoke').map(span => span.attributes.get('principal.id')),
        ['alice', undefined],
      )
    }).pipe(Effect.provide(memoryUsageStore)),
  )

  it.effect('a failed operation ends its span with an error status', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* makeKernel([tracingPlugin, usagePlugin, chatPlugin])
      const error = yield* Effect.flip(kernel.invoke(chatInvoke, { prompt: 'fail', costMicros: 0 }).pipe(Effect.provideService(Tracer.Tracer, tracer)))
      assert.strictEqual(error._tag, 'ChatFailed')
      assert.deepStrictEqual(
        spans.map(span => [span.name, span.status]),
        [['op chat.invoke', 'error']],
      )
    }).pipe(Effect.provide(memoryUsageStore)),
  )

  it.effect('a stream operation gets one span covering the whole stream', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* makeKernel([tracingPlugin, chatPlugin])
      const words = yield* Stream.runCollect(kernel.stream(chatStream, { words: 3 })).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.strictEqual(words.length, 3)
      assert.deepStrictEqual(
        spans.map(span => span.name),
        ['op chat.stream'],
      )
    }).pipe(Effect.provide(memoryUsageStore)),
  )

  it.effect('a pinned call is traced with the plan identity that served it', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* makeKernel([tracingPlugin, usagePlugin])
      const pin = yield* kernel.pin
      yield* kernel.invoke(usageReport, { groupBy: 'model' }, { pin }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      yield* kernel.invoke(usageReport, { groupBy: 'model' }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.deepStrictEqual(
        spans.map(span => span.attributes.get('plan.identity')),
        [pin.identity, undefined],
      )
      yield* pin.release
    }).pipe(Effect.provide(memoryUsageStore)),
  )

  it.effect('is opt-in: without the plugin the operation compiles to its implementation', () =>
    Effect.gen(function* () {
      const plain = yield* makeKernel([usagePlugin])
      const plainPlan = yield* plain.explain(usageReport)
      assert.isTrue(plainPlan.direct)
      assert.deepStrictEqual(
        plainPlan.steps.map(step => step.contribution),
        ['usage/store'],
      )

      const traced = yield* makeKernel([tracingPlugin, usagePlugin])
      const tracedPlan = yield* traced.explain(usageReport)
      assert.isFalse(tracedPlan.direct)
      assert.deepStrictEqual(
        tracedPlan.steps.map(step => `${step.phase}:${step.contribution}`),
        ['around:tracing/span', 'impl:usage/store'],
      )
    }).pipe(Effect.provide(memoryUsageStore)),
  )
})
