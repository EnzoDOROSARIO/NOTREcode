import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withInvocation } from '@maocode/kernel'
import { Effect } from 'effect'
import { capabilitiesAccept, capabilitiesGrant, federatedOperations, messagesList, messagesSend, threadsCreate } from './src/contracts.ts'
import { startInstallation } from './src/installation.ts'
import { NodeFederationLayer } from './src/platform.ts'
import { spawnHost } from './src/spawn-host.ts'

const iterations = Number(process.argv[2] ?? 1000)
const warmup = 100

const measure = <A, E>(label: string, call: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    for (let index = 0; index < warmup; index++) yield* call
    const samples: Array<number> = []
    for (let index = 0; index < iterations; index++) {
      const started = performance.now()
      yield* call
      samples.push(performance.now() - started)
    }
    samples.sort((left, right) => left - right)
    const at = (quantile: number) => (samples[Math.min(samples.length - 1, Math.floor(samples.length * quantile))] ?? 0).toFixed(3)
    const mean = samples.reduce((sum, sample) => sum + sample, 0) / samples.length
    return { label, n: iterations, p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99), meanMs: mean.toFixed(3) }
  })

const main = Effect.gen(function* () {
  const directory = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), 'mao-federation-bench-'))),
    path => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
  )
  const a = yield* startInstallation({ databasePath: join(directory, 'a.sqlite') })
  const b = yield* startInstallation({ databasePath: join(directory, 'b.sqlite') })
  const alice = yield* a.participant('alice')
  const bob = yield* b.participant('bob')
  const { resource } = yield* a.kernel.invoke(threadsCreate, { title: 'bench' })
  yield* b.kernel.invoke(
    capabilitiesAccept,
    yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: federatedOperations, ttlMs: 600_000 }),
  )
  const asAlice = withInvocation({ participant: alice, scope: {}, correlationId: 'bench' })
  const asBob = withInvocation({ participant: bob, scope: {}, correlationId: 'bench' })

  const remote = yield* spawnHost({ databasePath: join(directory, 'remote.sqlite'), grantee: bob.id })
  yield* b.kernel.invoke(capabilitiesAccept, remote.invitation)
  const remoteResource = remote.invitation.capability.capability.resource

  const results = [
    yield* measure('local messages.send (A on A)', a.kernel.invoke(messagesSend, { resource, text: 'x' }).pipe(asAlice)),
    yield* measure('federated messages.send (B -> A, same process)', b.kernel.invoke(messagesSend, { resource, text: 'x' }).pipe(asBob)),
    yield* measure('federated messages.send (B -> A, separate process)', b.kernel.invoke(messagesSend, { resource: remoteResource, text: 'x' }).pipe(asBob)),
    yield* measure('local messages.list (A on A, growing thread)', a.kernel.invoke(messagesList, { resource }).pipe(asAlice)),
  ]
  console.table(results)
}).pipe(Effect.scoped, Effect.provide(NodeFederationLayer))

await Effect.runPromise(main)
