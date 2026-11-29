// Ceiling of "compile the contribution chain into straight-line code": per-call cost of kernel.invoke against the
// same contributions run by the compiled plan alone, and against hand-forged code a partial evaluator would emit.
// Usage (repo root): node poc/forge-kernel/dispatch.ts [iterations]
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { contribute, definePlugin, Kernel, makeKernel, OperationDenied, Verdict, coreScopeModel, makeApprovalIssuer } from '../../packages/kernel/src/index.ts'
import { scopeRanking } from '../../packages/kernel/src/invocation.ts'
import { compilePlan, type Registered } from '../../packages/kernel/src/plan.ts'
import type { Contribution } from '../../packages/kernel/src/contribution.ts'
import { coreThreads, threadsList } from '../../packages/kernel/test/fixtures.ts'

const input = { project: 'p1' }
const threads = [{ id: 't1', title: 'a', project: 'p1' }]

// The plugin code itself, shared by every variant so only the dispatch differs.
const impl = (i: typeof input) => Effect.sync(() => threads.filter(thread => thread.project === i.project))
const guard = () => Effect.succeed(Verdict.allow)
const wrap =
  <A, E, R>(next: (i: typeof input) => Effect.Effect<A, E, R>) =>
  (i: typeof input) =>
    next(i)
const map = <A>(out: A) => Effect.succeed(out)

const decorated = definePlugin({
  id: 'decorated',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(threadsList).admit({ name: 'guard', guard }),
    contribute(threadsList).around({ name: 'around', wrap }),
    contribute(threadsList).finalize({ name: 'finalize', map }),
  ]),
})

// What a forge would emit for `threads.list` under this profile: the winning impl, the guard, the wrapper and the
// finaliser inlined in their resolved order, with no registry lookup, plan cache, context read or generation tracking.
const forgedDecorated = (i: typeof input) =>
  Effect.flatMap(guard(), verdict =>
    verdict._tag === 'Allow'
      ? Effect.flatMap(wrap(impl)(i), map)
      : Effect.fail(new OperationDenied({ operationId: 'threads.list', reason: 'denied', by: 'decorated/guard', hint: '' })),
  )

const measure = (label: string, iterations: number, run: () => Effect.Effect<unknown, unknown>) =>
  Effect.gen(function* () {
    for (let index = 0; index < 20_000; index++) yield* run()
    const rounds: Array<number> = []
    for (let round = 0; round < 5; round++) {
      const start = performance.now()
      for (let index = 0; index < iterations; index++) yield* run()
      rounds.push(((performance.now() - start) * 1e6) / iterations)
    }
    rounds.sort((a, b) => a - b)
    return { label, nsPerCall: Math.round(rounds[2] ?? 0), min: Math.round(rounds[0] ?? 0), max: Math.round(rounds[4] ?? 0) }
  })

const program = Effect.gen(function* () {
  const iterations = Number((yield* (yield* Stdio.Stdio).args)[0] ?? 200_000)
  const plain = yield* makeKernel([coreThreads])
  const withContributions = yield* makeKernel([coreThreads, decorated])
  // The plan the kernel caches for this operation, run without the invoke wrapper (context read, pin, inflight, provide).
  const registered = (pluginId: string, specs: ReadonlyArray<Contribution>): ReadonlyArray<Registered> =>
    specs.map((entry, index) => ({ id: `${pluginId}/${index}`, pluginId, spec: entry.spec }))
  const contributions = [
    ...registered('core-threads', [contribute(threadsList).impl({ name: 'local', strength: 'default', run: impl })]),
    ...registered('decorated', [
      contribute(threadsList).admit({ name: 'guard', guard }),
      contribute(threadsList).around({ name: 'around', wrap }),
      contribute(threadsList).finalize({ name: 'finalize', map }),
    ]),
  ]
  const plan = compilePlan({
    operation: threadsList,
    generation: 1,
    contributions,
    invocation: { participant: { id: 'bench', kind: 'human' }, scope: {}, correlationId: 'c' },
    key: undefined,
    scopes: scopeRanking(coreScopeModel),
    approverOf: makeApprovalIssuer().approverOf,
  })
  if (!('run' in plan)) return yield* Effect.die(plan)
  // SAFETY: `threads.list` is a query, so its compiled plan returns an Effect; the plan only requires `Kernel`, provided below.
  const planRun = plan.run as (query: typeof input) => Effect.Effect<unknown, unknown, Kernel>
  const results = [
    yield* measure('direct impl (no contributions)', iterations, () => impl(input)),
    yield* measure('kernel.invoke, impl only', iterations, () => plain.invoke(threadsList, input)),
    yield* measure('forged straight-line: admit+around+impl+finalize', iterations, () => forgedDecorated(input)),
    yield* measure('compiled plan.run (no invoke wrapper)', iterations, () => planRun(input).pipe(Effect.provideService(Kernel, withContributions))),
    yield* measure('kernel.invoke, admit+around+impl+finalize', iterations, () => withContributions.invoke(threadsList, input)),
  ]
  console.table(results)
})

await Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer)))
