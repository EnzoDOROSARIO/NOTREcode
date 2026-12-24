/**
 * What enabling `policies` costs per operation call: one `admit` guard, one `PRAGMA data_version`, one rule scan.
 *
 *   node plugins/policies/bench/noop.ts [iterations=200000] [runs=3]
 *
 * The plugin is off by default because an `admit` guard on every operation means no operation compiles to its bare
 * implementation while it is on (AGENTS.md "the fast path stays fast"). This bench puts a number on that: an operation
 * whose impl is `Effect.succeed`, called through the kernel, with and without the plugin, and the pieces between them —
 * the kernel's own dispatch, one admit that allows, that admit inside a span, and the plugin's `PRAGMA data_version` on
 * its own.
 *
 * The caller is an **agent** (`{ kind: 'agent' }`), not the person at the keyboard: `policies` exempts `human` by
 * default, so a human call stops at one `Set` lookup before the rules. Both are measured, because the difference is what
 * the exemption buys.
 *
 * One kernel per variant, booted once, warmed for 5 000 calls before each run's clock starts. Iterations are
 * back-to-back calls of the same operation with the same input, so this is the call path and nothing else: no IO, no
 * journal, no turn. `runs` repeats each variant and the table keeps the median with its min and max: the numbers move
 * with what else the machine runs, so read the ratio inside one run, never one number across machines.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute, contributeEach, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { SqlClient } from 'effect/sql'
import { policiesPlugin } from '../src/index.ts'

/** The measured operation: no input, no work, so a call costs the path and not the implementation. */
const noop = defineOperation({
  id: 'bench.noop',
  kind: 'query',
  description: 'Does nothing, so a bench measures the call path rather than the work. Runs only when the user asked.',
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
})

const noopPlugin = definePlugin({
  id: 'bench-noop',
  version: '1.0.0',
  operations: [noop],
  setup: Effect.succeed([contribute(noop).impl({ name: 'ok', run: () => Effect.succeed({ ok: true }) })]),
})

/**
 * One `admit` on the same operation, allowing, and reading `CurrentInvocation` as the policies guard does: the piece
 * `policies` adds that is not its own rules.
 */
const admitPlugin = definePlugin({
  id: 'bench-admit',
  version: '1.0.0',
  setup: Effect.succeed([
    contributeEach({
      select: operation => operation.id === noop.id,
      build: operation => ({
        phase: 'admit',
        name: `allow:${operation.id}`,
        guard: () => Effect.map(CurrentInvocation, () => Verdict.allow),
      }),
    }),
  ]),
})

/** The same admit inside a span, as `policies` wrapped every check until 2026-12-24: what that span costs. */
const spanPlugin = definePlugin({
  id: 'bench-admit-span',
  version: '1.0.0',
  setup: Effect.succeed([
    contributeEach({
      select: operation => operation.id === noop.id,
      build: operation => ({
        phase: 'admit',
        name: `allow:${operation.id}`,
        guard: () => Effect.map(CurrentInvocation, () => Verdict.allow).pipe(Effect.withSpan('policies check', { attributes: { operation: operation.id } })),
      }),
    }),
  ]),
})

/** Rules that match nothing, so the variant measures the scan over rules and not a refusal path. */
const rules = ['no force push', 'no rm -rf', 'no drop table', 'no publish', 'no ssh'].map(name => ({
  name,
  tool: `never.${name.replaceAll(' ', '-')}`,
  match: name,
  reason: 'the bench never calls this',
}))

/** An agent caller, so the guard is not exempt and does the rule lookup. */
const agent: Invocation = { participant: { id: 'agent:bench', kind: 'agent' }, scope: {}, correlationId: 'bench' }

const warmup = 5_000

const medianOf = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2) : (sorted[middle] ?? Number.NaN)
}

const measure = (label: string, iterations: number, runs: number, run: Effect.Effect<unknown, unknown>) =>
  Effect.gen(function* () {
    const perCall: Array<number> = []
    for (let repeat = 0; repeat < runs; repeat++) {
      for (let index = 0; index < warmup; index++) yield* run
      const start = performance.now()
      for (let index = 0; index < iterations; index++) yield* run
      perCall.push(Math.round(((performance.now() - start) * 1e6) / iterations))
    }

    const sorted = perCall.toSorted((left, right) => left - right)
    return { label, medianNs: medianOf(perCall), minNs: sorted[0] ?? Number.NaN, maxNs: sorted[sorted.length - 1] ?? Number.NaN }
  })

/** Linux's own load average; absent on macOS, where the run records it by hand instead. */
const loadAverage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const status = yield* fs.readFileString('/proc/loadavg').pipe(Effect.option)

  return status._tag === 'Some' ? status.value.trim().split(' ').slice(0, 3).join(' ') : 'not recorded'
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const iterations = Number(args[0] ?? 200_000)
  const runs = Number(args[1] ?? 3)
  const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'policies-bench.db')

  const results = yield* Effect.gen(function* () {
    const plain = yield* makeKernel([noopPlugin])
    const admitted = yield* makeKernel([noopPlugin, admitPlugin])
    const spanned = yield* makeKernel([noopPlugin, spanPlugin])
    const guarded = yield* makeKernel([noopPlugin, policiesPlugin()])
    const withRules = yield* makeKernel([noopPlugin, policiesPlugin({ rules })])
    const sql = yield* SqlClient.SqlClient

    const dataVersion = sql<{ readonly data_version: number }>`PRAGMA data_version`
    const call = (kernel: typeof plain) => kernel.invoke(noop, {}).pipe(withInvocation(agent))
    return [
      yield* measure('kernel.invoke, no contributions', iterations, runs, call(plain)),
      yield* measure('kernel.invoke, one admit that allows', iterations, runs, call(admitted)),
      yield* measure('kernel.invoke, that admit inside a span', iterations, runs, call(spanned)),
      yield* measure('policies enabled, person at the keyboard (exempt)', iterations, runs, guarded.invoke(noop, {})),
      yield* measure('policies enabled, agent caller, no rules', iterations, runs, call(guarded)),
      yield* measure('policies enabled, agent caller, five rules', iterations, runs, call(withRules)),
      yield* measure('PRAGMA data_version on its own', iterations, runs, dataVersion),
    ]
  }).pipe(Effect.provide(SqlitePlatform.node({ filename })))

  console.log(`load average ${yield* loadAverage}, ${iterations} iterations, ${runs} runs, median ns per call`)
  console.table(results)
})

await Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer)))
