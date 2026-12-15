/**
 * Isolation bridge overhead per call: an isolated plugin's contribution against the same work in-process.
 * `node packages/plugin-host/bench/bridge.ts [iterations]` (default 2000). Numbers go to the README's isolation section.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Layer, Stdio } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { born, greet } from '../test/fixtures.ts'
import { emptyGrant, isolatedWorkspace } from '../test/isolation.ts'

const measure = (label: string, iterations: number, run: Effect.Effect<unknown, unknown>) =>
  Effect.gen(function* () {
    for (let index = 0; index < Math.min(500, iterations); index++) yield* run
    const start = performance.now()
    for (let index = 0; index < iterations; index++) yield* run

    const elapsed = performance.now() - start
    return { label, microsPerCall: Math.round((elapsed * 1e3) / iterations) }
  })

const program = Effect.gen(function* () {
  const iterations = Number((yield* (yield* Stdio.Stdio).args)[0] ?? 2_000)
  const { kernel, host } = yield* isolatedWorkspace({ id: 'bench', grant: emptyGrant })
  const startedAt = performance.now()
  const outcome = yield* host.reload
  const startMillis = Math.round(performance.now() - startedAt)
  if (outcome._tag !== 'Reloaded') return yield* Effect.die(new Error(`the isolated plugin did not load: ${JSON.stringify(outcome)}`))
  const results = [
    yield* measure('in-process base impl (demo.born)', iterations, kernel.invoke(born, {})),
    yield* measure('isolated impl, 1 round trip (bench.ping)', iterations, kernel.invokeEncoded('bench.ping', {})),
    yield* measure('isolated impl + host previous, 2 round trips (demo.greet)', iterations, kernel.invoke(greet, { name: 'ada' })),
    yield* measure('isolated impl reading a file (bench.read, denied path)', iterations, kernel.invokeEncoded('bench.read', { path: '/etc/hosts' })),
  ]
  console.table(results)
  console.log(`generation with one isolated plugin (spawn + import + setup): ${startMillis} ms`)
})

await Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto))))
