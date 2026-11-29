import { assert, describe, it } from '@effect/vitest'
import { Effect, Tracer } from 'effect'
import { scriptedModels } from '../src/scripted.ts'
import { type ModelsSettings } from '../src/settings.ts'
import { ask, collect, modelsKernel, recordingTracer } from './harness.ts'

/**
 * The opt-in as a named fixture: this file must typecheck and run against the source that has no
 * `firstUsefulEventTiming` key yet, so the red run fails on the missing span attribute and not on a config decode.
 */
interface TimingSettings extends ModelsSettings {
  readonly firstUsefulEventTiming?: boolean
}

const timingOn = (extra: TimingSettings = {}): ModelsSettings => {
  const settings: TimingSettings = { ...extra, firstUsefulEventTiming: true }
  return settings
}

/** The `model call` span one provider attempt opened: where a provider records what its call cost and produced. */
const modelCallSpan = (spans: ReadonlyArray<Tracer.NativeSpan>) => {
  const span = spans.find(entry => entry.name === 'model call')
  assert(span !== undefined, 'no model call span was recorded')
  return span
}

/** Only the first-event keys a span carries: kind and elapsed_ms for an answer, outcome when there was none. */
const firstEventAttributes = (span: Tracer.NativeSpan) => [...span.attributes].filter(([key]) => key.startsWith('model.first_event.'))

describe('models.firstUsefulEventTiming', () => {
  it.effect('records only the first useful model event', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{ reasoning: ['thin', 'king'], text: ['Hel', 'lo'] }] })], timingOn())
      yield* collect(kernel, ask('scripted/default', 'hi')).pipe(Effect.provideService(Tracer.Tracer, tracer))

      const span = modelCallSpan(spans)
      // Reasoning streams before the text, so the first wait a user feels ends on the first reasoning delta.
      assert.strictEqual(span.attributes.get('model.first_event.kind'), 'reasoning')
      const elapsed = span.attributes.get('model.first_event.elapsed_ms')
      assert.isNumber(elapsed, 'a first event carries its elapsed time')
      assert.isAtLeast(Number(elapsed), 0)
      // One event per attempt: the later text deltas, the finish and its usage add none of these keys.
      assert.deepStrictEqual(
        firstEventAttributes(span)
          .map(([key]) => key)
          .sort(),
        ['model.first_event.elapsed_ms', 'model.first_event.kind'],
      )
      assert.isUndefined(span.attributes.get('model.first_event.outcome'))
    }),
  )

  it.effect('a text-only answer times the text delta', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{ text: ['Hi'] }] })], timingOn())
      yield* collect(kernel, ask('scripted/default', 'hi')).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.strictEqual(modelCallSpan(spans).attributes.get('model.first_event.kind'), 'text')
    }),
  )

  it.effect('a tool call is the first useful event when nothing streams before it', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{ toolCalls: [{ id: 'c1', name: 'read', params: { path: 'README.md' } }] }] })], timingOn())
      yield* collect(kernel, {
        ...ask('scripted/default', 'open the readme'),
        tools: [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }],
      }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      const span = modelCallSpan(spans)
      assert.strictEqual(span.attributes.get('model.first_event.kind'), 'tool')
      // The arguments the model sent are tool output: the span names the kind, never the payload.
      assert.isUndefined(span.attributes.get('model.first_event.params'))
    }),
  )

  it.effect('a clean answer with no output is empty, not a zero-millisecond first event', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{}] })], timingOn())
      yield* collect(kernel, ask('scripted/default', 'hi')).pipe(Effect.provideService(Tracer.Tracer, tracer))
      const span = modelCallSpan(spans)
      assert.strictEqual(span.attributes.get('model.first_event.outcome'), 'empty')
      assert.isUndefined(span.attributes.get('model.first_event.elapsed_ms'))
      assert.isUndefined(span.attributes.get('model.first_event.kind'))
    }),
  )

  it.effect('a failure before any output is an error, and a failure after output is neither', () =>
    Effect.gen(function* () {
      const failing = recordingTracer()
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{ fail: 'auth' }] })], timingOn())
      const error = yield* Effect.flip(collect(kernel, ask('scripted/default', 'hi')).pipe(Effect.provideService(Tracer.Tracer, failing.tracer)))
      assert(error._tag === 'ModelError')
      const failed = modelCallSpan(failing.spans)
      assert.strictEqual(failed.attributes.get('model.first_event.outcome'), 'error')
      assert.isUndefined(failed.attributes.get('model.first_event.elapsed_ms'))

      // The stream broke after the text: the user already saw the answer start, so this is not an empty call.
      const partial = recordingTracer()
      const partialKernel = yield* modelsKernel([scriptedModels({ turns: [{ text: ['Half'], failAfterParts: 'server' }] })], timingOn())
      yield* Effect.flip(collect(partialKernel, ask('scripted/default', 'hi')).pipe(Effect.provideService(Tracer.Tracer, partial.tracer)))
      const partialSpan = modelCallSpan(partial.spans)
      assert.strictEqual(partialSpan.attributes.get('model.first_event.kind'), 'text')
      assert.isUndefined(partialSpan.attributes.get('model.first_event.outcome'))
    }),
  )

  it.effect('off by default: no first-event key is recorded', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{ reasoning: ['think'], text: ['Hello'] }] })])
      yield* collect(kernel, ask('scripted/default', 'hi')).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.deepStrictEqual(firstEventAttributes(modelCallSpan(spans)), [])
    }),
  )
})
