import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { contribute, Verdict } from '../src/contribution.ts'
import { withInvocation } from '../src/invocation.ts'
import { makeKernel } from '../src/kernel.ts'
import { definePlugin } from '../src/plugin.ts'
import { coreThreads, threadsList } from '../test/fixtures.ts'

const input = { project: 'p1' }
const threads = [{ id: 't1', title: 'a', project: 'p1' }]
const direct = (_: typeof input) => Effect.sync(() => threads)

const decorated = definePlugin({
  id: 'decorated',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(threadsList).admit({ name: 'guard', guard: () => Effect.succeed(Verdict.allow) }),
    contribute(threadsList).around({ name: 'around', wrap: next => i => next(i) }),
    contribute(threadsList).finalize({ name: 'finalize', map: out => Effect.succeed(out) }),
  ]),
})
const observed = definePlugin({
  id: 'observed',
  version: '1.0.0',
  setup: Effect.succeed([contribute(threadsList).observe({ name: 'observer', tap: () => Effect.void })]),
})
const scoped = definePlugin({
  id: 'scoped',
  version: '1.0.0',
  setup: Effect.succeed([contribute(threadsList).impl({ name: 'project', scope: { level: 'project', id: 'p1' }, run: () => Effect.sync(() => threads) })]),
})

const measure = (label: string, iterations: number, run: Effect.Effect<unknown, unknown>) =>
  Effect.gen(function* () {
    for (let index = 0; index < 5_000; index++) yield* run
    const start = performance.now()
    for (let index = 0; index < iterations; index++) yield* run

    const elapsed = performance.now() - start
    return { label, nsPerCall: Math.round((elapsed * 1e6) / iterations) }
  })

const program = Effect.gen(function* () {
  const iterations = Number((yield* (yield* Stdio.Stdio).args)[0] ?? 200_000)
  const plain = yield* makeKernel([coreThreads])
  const withContributions = yield* makeKernel([coreThreads, decorated])
  const withScope = yield* makeKernel([coreThreads, scoped])
  const withObserver = yield* makeKernel([coreThreads, observed])
  const results = [
    yield* measure('direct Effect call', iterations, direct(input)),
    yield* measure('kernel.invoke, no contributions (direct plan)', iterations, plain.invoke(threadsList, input)),
    yield* measure('kernel.invoke, admit + around + finalize', iterations, withContributions.invoke(threadsList, input)),
    yield* measure('kernel.invoke, one detached observer', iterations, withObserver.invoke(threadsList, input)),
    yield* measure(
      'kernel.invoke, project-scoped impl (keyed plan lookup)',
      iterations,
      withScope.invoke(threadsList, input).pipe(withInvocation({ participant: { id: 'me', kind: 'human' }, scope: { project: 'p1' }, correlationId: 'c' })),
    ),
  ]
  console.table(results)
})

await Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer)))
