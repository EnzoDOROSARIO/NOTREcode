// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { RunInspection, TraceDetail, TraceSpan, TraceSummary } from '@maocode/observability/traces-schemas'
import { Effect } from 'effect'
import { InspectRun, LoadTraces, OpenTrace, TracesEvents, TracesMessage, TracesNoDeps, TurnOnTracing } from '../src/web/views/traces-component.ts'

const summary = {
  traceId: 'tr-1',
  name: 'op runs.start',
  operationId: 'runs.start',
  startedAt: 0,
  durationMs: 12,
  spans: 2,
  errors: 0,
  correlationId: null,
  thread: null,
  runId: 'run-1',
  planIdentity: null,
} satisfies typeof TraceSummary.Type

const span = (spanId: string, name: string, depth: number, offsetMs: number): typeof TraceSpan.Type => ({
  spanId,
  parentSpanId: null,
  name,
  status: 'ok',
  startedAt: offsetMs,
  offsetMs,
  durationMs: 5,
  depth,
  indent: '',
  attributes: {},
})

const detail = { ...summary, tree: [span('s1', 'op models.invoke', 0, 0), span('s2', 'op usage.record', 1, 6)] } satisfies typeof TraceDetail.Type

const inspection = {
  run: { runId: 'run-1', kind: 'agent.turn', state: 'completed', reason: null, threadId: null, createdAt: 0, updatedAt: 1, planIdentity: null },
  duration: '12ms',
  timeline: [],
  traces: [],
  decisions: [],
  usage: null,
  model: null,
  modelChanges: [],
  missing: [],
} satisfies typeof RunInspection.Type

const startThread = HtmlLocator.role('button', { name: 'Start a thread' })

describe('Traces on Effect UI', () => {
  it.effect('scene: tracing off offers Turn tracing on, which reads the list once it is on', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TracesNoDeps, {})
      s.resolve(LoadTraces, TracesMessage.Off())
        .expect(Locator.text('Tracing is off: no span is recorded until it is on (each call then costs a little more).'))
        .toExist()
        .click(HtmlLocator.role('button', { name: 'Turn tracing on' }))
        .expectExact(TurnOnTracing.make())
        .resolve(TurnOnTracing, TracesMessage.Loaded({ traces: [] }))
        .expect(Locator.attr('id', 'inspect-form'))
        .toExist()
    }),
  )

  it.effect('scene: with no stored trace it offers Start a thread, which tells the shell', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TracesNoDeps, {})
      s.resolve(LoadTraces, TracesMessage.Loaded({ traces: [] }))
        .expect(Locator.text('No stored traces yet: run something.'))
        .toExist()
        .click(startThread)
        .emitted(TracesEvents.RequestedNewThread())
    }),
  )

  it.effect('scene: a trace row opens its waterfall, and Back reads the list again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TracesNoDeps, {})
      s.resolve(LoadTraces, TracesMessage.Loaded({ traces: [summary] }))
        .expect(Locator.attr('data-run', 'run-1'))
        .toExist()
        .click(Locator.attr('data-trace', 'tr-1'))
        .expectExact(OpenTrace.make({ traceId: 'tr-1' }))
        .resolve(OpenTrace, TracesMessage.ReceivedTrace({ trace: detail }))
        .expect(Locator.text('op models.invoke'))
        .toExist()
        .expect(startThread)
        .toBeAbsent()
        .click(Locator.attr('id', 'trace-back'))
        .expectExact(LoadTraces)
        .resolve(LoadTraces, TracesMessage.Loaded({ traces: [] }))
        .expect(Locator.attr('id', 'traces-list'))
        .toBeAbsent()
    }),
  )

  it.effect('story: a run id inspects that run, and a failed read shows why as an alert', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(TracesNoDeps, {})
      s.resolve(LoadTraces, TracesMessage.Loaded({ traces: [] }))
        .send(TracesMessage.RunTyped({ value: 'run-1' }))
        .send(TracesMessage.Inspected())
        .expectExact(InspectRun.make({ runId: 'run-1' }))
        .resolve(InspectRun, TracesMessage.ReceivedInspection({ inspection }))
      assert.strictEqual(s.model.inspection?.run.state, 'completed')
      s.send(TracesMessage.Refresh()).expectExact(LoadTraces)
      s.resolve(LoadTraces, TracesMessage.Failed({ message: 'Disconnected: retry' }))
      assert.strictEqual(s.model.error, 'Disconnected: retry')
    }),
  )
})
