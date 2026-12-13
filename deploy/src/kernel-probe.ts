import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { OperationDenied, PlanDrift } from '@notrecode/kernel/errors'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Fiber, Schema, Stream } from 'effect'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * A self-contained runtime probe: the kernel features a hosted runtime could break (guards, observe taps, streams,
 * timers, subscription restart on reload, pins and `PlanDrift`, `explain`). Ported from the PoC, where it ran unchanged in
 * Node and workerd. It needs no storage and no services, so it validates the platform, not the deployment.
 */
const echo = defineOperation({ id: 'probe.echo', kind: 'mutation', input: Schema.String, output: Schema.String })
const count = defineOperation({ id: 'probe.count', kind: 'stream', input: Schema.Number, output: Schema.Number })
const watch = defineOperation({
  id: 'probe.watch',
  kind: 'subscription',
  input: Schema.Void,
  output: Schema.String,
  onGenerationChange: 'restart',
})

const versioned = (version: string, observed: Deferred.Deferred<string>) =>
  definePlugin({
    id: 'probe',
    version,
    operations: [echo, count, watch],
    setup: Effect.succeed([
      contribute(echo).impl({ name: 'impl', run: input => Effect.succeed(`${version}:${input}`) }),
      contribute(echo).admit({
        name: 'no-secrets',
        guard: input => Effect.succeed(input === 'secret' ? Verdict.deny('no secrets') : Verdict.allow),
      }),
      contribute(echo).observe({
        name: 'tap',
        tap: event => (event._tag === 'Succeeded' ? Deferred.succeed(observed, event.output).pipe(Effect.asVoid) : Effect.void),
      }),
      contribute(count).impl({ name: 'impl', run: input => Stream.range(1, input) }),
      contribute(watch).impl({ name: 'impl', run: () => Stream.concat(Stream.make(version), Stream.never) }),
    ]),
  })

export const ProbeResult = Schema.Struct({ name: Schema.String, ok: Schema.Boolean, detail: Schema.String })
export type ProbeResult = typeof ProbeResult.Type

const check = (name: string, effect: Effect.Effect<{ readonly ok: boolean; readonly detail: string }, unknown>) =>
  effect.pipe(
    Effect.timeout('2 seconds'),
    Effect.catchCause(cause => Effect.succeed({ ok: false, detail: String(cause) })),
    Effect.map((result): ProbeResult => ({ name, ok: result.ok, detail: result.detail })),
  )

/** Exercises the kernel features a hosted runtime could break. Runs unchanged in Node and in workerd. */
export const runKernelProbe = Effect.gen(function* () {
  const observed = yield* Deferred.make<string>()
  const kernel = yield* makeKernel([versioned('v1', observed)])
  const results: Array<ProbeResult> = []

  results.push(
    yield* check(
      'invoke + observe (forkDetach)',
      Effect.gen(function* () {
        const output = yield* kernel.invoke(echo, 'hi')
        const tapped = yield* Deferred.await(observed)

        return { ok: output === 'v1:hi' && tapped === 'v1:hi', detail: `${output} / observed ${tapped}` }
      }),
    ),
    yield* check(
      'admit deny',
      Effect.map(Effect.flip(kernel.invoke(echo, 'secret')), error => ({ ok: error instanceof OperationDenied, detail: error._tag })),
    ),
    yield* check(
      'stream kind',
      Effect.map(Stream.runCollect(kernel.stream(count, 3)), values => ({ ok: values.join(',') === '1,2,3', detail: values.join(',') })),
    ),
    yield* check(
      'timer (Effect.sleep 20ms)',
      Effect.gen(function* () {
        const started = WallClock.currentTimeMillis()
        yield* Effect.sleep('20 millis')

        const elapsed = WallClock.currentTimeMillis() - started
        return { ok: elapsed >= 15, detail: `Date.now advanced ${elapsed}ms` }
      }),
    ),
  )

  const pin = yield* kernel.pin
  results.push(
    yield* check(
      'subscription restarts on reload; pinned run keeps v1, then drifts once released',
      Effect.gen(function* () {
        const seen: Array<string> = []
        const first = yield* Deferred.make<void>()
        const second = yield* Deferred.make<void>()
        const fiber = yield* kernel.stream(watch, undefined).pipe(
          Stream.tap(value => Effect.suspend(() => (seen.push(value) >= 2 ? Deferred.succeed(second, undefined) : Deferred.succeed(first, undefined)))),
          Stream.runDrain,
          Effect.forkChild,
        )
        yield* Deferred.await(first)
        yield* kernel.reload([versioned('v2', yield* Deferred.make<string>())])
        yield* Deferred.await(second)
        yield* Fiber.interrupt(fiber)
        const pinned = yield* kernel.invoke(echo, 'x', { pin })
        const current = yield* kernel.invoke(echo, 'x')
        yield* pin.release
        const drift = yield* Effect.flip(kernel.invoke(echo, 'x', { pin }))

        return {
          ok: seen.join(',') === 'v1,v2' && pinned === 'v1:x' && current === 'v2:x' && drift instanceof PlanDrift,
          detail: `${seen.join(',')} pinned=${pinned} current=${current} released=${drift._tag}`,
        }
      }),
    ),
    yield* check(
      'explain',
      Effect.map(kernel.explain(echo), plan => ({
        ok: plan.impl.winner === 'probe/impl' && plan.generation === 2,
        detail: `${plan.impl.winner}@gen${plan.generation}`,
      })),
    ),
  )

  return results
}).pipe(Effect.scoped)
