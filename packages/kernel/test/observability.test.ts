import { assert, describe, it } from '@effect/vitest'
import { Cause, Context, Effect, Queue, Random, Schema, Stream } from 'effect'
import { contribute, type ObserveEvent, Verdict } from '../src/contribution.ts'
import { WireError } from '../src/errors.ts'
import { DecisionLog, makeDecisionRing } from '../src/explain.ts'
import { withInvocation } from '../src/invocation.ts'
import { makeKernel } from '../src/kernel.ts'
import { defineOperation } from '../src/operation.ts'
import { type ObserverFailure } from '../src/plan.ts'
import { definePlugin, type Plugin } from '../src/plugin.ts'
import { coreThreads, threadsList, threadsWatch, toolsExecute } from './fixtures.ts'
import { human } from './invocation.ts'

const plugin = (id: string, setup: Plugin['setup']): Plugin => definePlugin({ id, version: '1.0.0', setup })

const inProject = (project: string) => withInvocation(human('me', { scope: { project }, correlationId: 'c' }))

/** Observers run detached; a queue lets a test wait for the n events it expects instead of sleeping. */
const recorder = Effect.map(Queue.unbounded<ObserveEvent<unknown, unknown, unknown>>(), queue => ({
  tap: (event: ObserveEvent<unknown, unknown, unknown>) => Queue.offer(queue, event).pipe(Effect.asVoid),
  take: (count: number) => Effect.map(Effect.replicateEffect(Queue.take(queue), count), events => events.map(event => event._tag)),
}))

describe('keyed plan cache (P-10)', () => {
  it.live('keeps at most planCacheCapacity keyed plans and evicts the least recently used', () =>
    Effect.gen(function* () {
      const scoped = plugin(
        'scoped',
        Effect.succeed(
          ['a', 'b', 'c'].map(project =>
            contribute(threadsList).impl({ name: project, scope: { level: 'project', id: project }, run: () => Effect.succeed([]) }),
          ),
        ),
      )
      const kernel = yield* makeKernel([coreThreads, scoped], { planCacheCapacity: 2 })
      const call = (project: string) => kernel.invoke(threadsList, { project }).pipe(inProject(project))
      yield* call('a')
      yield* call('b')
      yield* call('a')
      yield* call('c')
      // LRU: `a` was used after `b`, so `b` goes. FIFO would have dropped `a` and miss on the next call.
      assert.deepStrictEqual(yield* kernel.planCache, { size: 2, capacity: 2, evictions: 1 })
      yield* call('a')
      assert.strictEqual((yield* kernel.planCache).evictions, 1)
      yield* call('b')
      assert.deepStrictEqual(yield* kernel.planCache, { size: 2, capacity: 2, evictions: 2 })
    }),
  )

  it.live('invariant plans (nothing scoped or matched) never enter the keyed cache', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([coreThreads], { planCacheCapacity: 1 })
      for (const project of ['a', 'b', 'c']) yield* kernel.invoke(threadsList, { project }).pipe(inProject(project))
      assert.deepStrictEqual(yield* kernel.planCache, { size: 0, capacity: 1, evictions: 0 })
    }),
  )
})

describe('stream observers (P-11)', () => {
  it.live('a stream notifies Started, each Element, then Completed', () =>
    Effect.gen(function* () {
      const events = yield* recorder
      const kernel = yield* makeKernel([coreThreads, plugin('watcher', Effect.succeed([contribute(threadsWatch).observe({ name: 'tap', tap: events.tap })]))])
      const pin = yield* kernel.pin
      yield* Stream.runDrain(kernel.stream(threadsWatch, { project: 'p1' }, { pin }))
      assert.deepStrictEqual(yield* events.take(3), ['Started', 'Element', 'Completed'])
    }),
  )

  it.live('a failing stream notifies Failed; a consumer that stops early notifies Completed with the element count', () =>
    Effect.gen(function* () {
      const ticks = defineOperation({ id: 'ticks', kind: 'subscription', input: Schema.Struct({ fail: Schema.Boolean }), output: Schema.Number })
      const events = yield* recorder
      const completed = yield* Queue.unbounded<ObserveEvent<unknown, unknown, unknown>>()
      const kernel = yield* makeKernel([
        definePlugin({
          id: 'ticks',
          version: '1.0.0',
          operations: [ticks],
          setup: Effect.succeed([
            contribute(ticks).impl({
              name: 'impl',
              run: input => (input.fail ? Stream.concat(Stream.make(1), Stream.die('boom')) : Stream.iterate(0, value => value + 1)),
            }),
            contribute(ticks).observe({
              name: 'tap',
              tap: event => Effect.andThen(events.tap(event), event._tag === 'Completed' ? Queue.offer(completed, event) : Effect.void),
            }),
          ]),
        }),
      ])
      yield* Effect.exit(Stream.runDrain(kernel.stream(ticks, { fail: true })))
      assert.deepStrictEqual(yield* events.take(3), ['Started', 'Element', 'Failed'])
      yield* Stream.runDrain(Stream.take(kernel.stream(ticks, { fail: false }), 2))
      assert.deepStrictEqual(yield* events.take(4), ['Started', 'Element', 'Element', 'Completed'])
      const done = yield* Queue.take(completed)
      assert.isTrue(done._tag === 'Completed' && done.elements === 2)
    }),
  )
})

describe('guard decisions (P-12)', () => {
  const policy = (events: { readonly tap: (event: ObserveEvent<unknown, unknown, unknown>) => Effect.Effect<void> }) =>
    plugin(
      'policy',
      Effect.succeed([
        contribute(toolsExecute).admit({
          name: 'gate',
          guard: input => Effect.succeed(input.tool === 'rm' ? Verdict.deny('destructive') : input.tool === 'curl' ? Verdict.ask('network') : Verdict.allow),
        }),
        contribute(toolsExecute).observe({ name: 'tap', tap: events.tap }),
      ]),
    )

  it.live('observers see Denied and Asked, and the errors carry a recovery hint', () =>
    Effect.gen(function* () {
      const events = yield* recorder
      const kernel = yield* makeKernel([coreThreads, policy(events)])
      const denied = yield* Effect.flip(kernel.invoke(toolsExecute, { tool: 'rm', args: '-rf' }))
      assert.deepStrictEqual(yield* events.take(1), ['Denied'])
      assert.strictEqual(denied._tag, 'OperationDenied')
      assert.match(denied.hint ?? '', /operations\.explain/)
      const asked = yield* Effect.flip(kernel.invoke(toolsExecute, { tool: 'curl', args: 'x' }))
      assert.deepStrictEqual(yield* events.take(1), ['Asked'])
      assert.match(asked.hint ?? '', /runs\.approve/)
    }),
  )

  it.live('the default DecisionLog keeps recent decisions instead of discarding them', () =>
    Effect.gen(function* () {
      const events = yield* recorder
      const kernel = yield* makeKernel([coreThreads, policy(events)])
      yield* Effect.flip(kernel.invoke(toolsExecute, { tool: 'rm', args: `ring-${yield* Random.next}` }).pipe(inProject('ring')))
      const log = Context.get(Context.empty(), DecisionLog)
      const last = log.recent?.().at(-1)
      assert.strictEqual(last?.contribution, 'policy/gate')
      assert.strictEqual(last?.verdict._tag, 'Deny')
    }),
  )

  it('the decision ring keeps the last N, oldest first', () => {
    const ring = makeDecisionRing(2)
    for (const id of ['a', 'b', 'c']) ring.record({ operationId: id, contribution: 'x', verdict: Verdict.allow, correlationId: id })
    assert.deepStrictEqual(
      ring.recent().map(decision => decision.operationId),
      ['b', 'c'],
    )
  })
})

describe('wire error hints (P-12)', () => {
  it.live('resolution, input and operation errors name a recovery path; operation hints pass through', () =>
    Effect.gen(function* () {
      const a = plugin('a', Effect.succeed([contribute(threadsList).impl({ name: 'impl', run: () => Effect.succeed([]) })]))
      const b = plugin('b', Effect.succeed([contribute(threadsList).impl({ name: 'impl', run: () => Effect.succeed([]) })]))
      const rejected = yield* Effect.flip(makeKernel([coreThreads, a, b]))
      assert.match(rejected.hint ?? '', /resolution error/)
      assert.match(rejected.errors[0]?.hint ?? '', /overrides/)

      class Nope extends Schema.TaggedError<Nope>()('Nope', { hint: Schema.String }) {}
      const failing = defineOperation({ id: 'failing', kind: 'query', input: Schema.Struct({ n: Schema.Number }), output: Schema.Number, error: Nope })
      const kernel = yield* makeKernel([
        definePlugin({
          id: 'failing',
          version: '1.0.0',
          operations: [failing],
          setup: Effect.succeed([contribute(failing).impl({ name: 'impl', run: () => Effect.fail(new Nope({ hint: 'set n to 2' })) })]),
        }),
      ])
      const invalid = yield* Effect.flip(kernel.invokeEncoded('failing', { n: 'x' }))
      assert.strictEqual(invalid._tag, 'InvalidInput')
      assert.match(invalid.hint ?? '', /tools\.list/)
      const failed = yield* Effect.flip(kernel.invokeEncoded('failing', { n: 1 }))
      assert.strictEqual(failed._tag, 'OperationFailed')
      assert.strictEqual(failed.hint, 'set n to 2')
      const unknown = yield* Effect.flip(kernel.invokeEncoded('missing', {}))
      assert.match(unknown.hint ?? '', /plugins\.enable/)
    }),
  )

  it('a wire error from a peer without hints still decodes', () => {
    const decoded = Schema.decodeUnknownSync(WireError)({ _tag: 'OperationDenied', operationId: 'x', reason: 'r', by: 'g' })
    assert.strictEqual(decoded._tag, 'OperationDenied')
    assert.isUndefined(decoded.hint)
  })

  it('a legacy ForceBelowOrg wire error decodes as ForceBelowFloor and re-encodes under the current name', () => {
    const decoded = Schema.decodeUnknownSync(WireError)({
      _tag: 'ResolutionError',
      operationId: 'threads.list',
      kind: 'ForceBelowOrg',
      involved: ['org-only'],
      message: 'org-only uses strength force below org scope',
    })
    assert.strictEqual(decoded._tag, 'ResolutionError')
    assert.strictEqual(decoded._tag === 'ResolutionError' ? decoded.kind : undefined, 'ForceBelowFloor')
    const encoded = Schema.encodeSync(WireError)(decoded)
    assert.strictEqual(encoded._tag === 'ResolutionError' ? encoded.kind : undefined, 'ForceBelowFloor')
  })
})

describe('observer failures', () => {
  it.live('a detached observer that dies goes to onObserverFailure; the call succeeds and the other observers still run', () =>
    Effect.gen(function* () {
      const events = yield* recorder
      const failures = yield* Queue.unbounded<ObserverFailure>()
      const kernel = yield* makeKernel(
        [
          coreThreads,
          plugin('broken', Effect.succeed([contribute(threadsList).observe({ name: 'die', tap: () => Effect.die(new Error('observer bug')) })])),
          plugin('watcher', Effect.succeed([contribute(threadsList).observe({ name: 'tap', tap: events.tap })])),
        ],
        { onObserverFailure: failure => Queue.offer(failures, failure).pipe(Effect.asVoid) },
      )
      const result = yield* kernel.invoke(threadsList, { project: 'p1' })
      assert.isArray(result)
      const failure = yield* Queue.take(failures)
      assert.deepInclude(failure, { operationId: 'threads.list', contribution: 'broken/die', pluginId: 'broken' })
      assert.include(String(Cause.squash(failure.cause)), 'observer bug')
      // Registered after the broken one: before the fix its defect ended the detached loop, so this never saw Succeeded.
      assert.deepStrictEqual(yield* events.take(2), ['Started', 'Succeeded'])
    }),
  )
})
