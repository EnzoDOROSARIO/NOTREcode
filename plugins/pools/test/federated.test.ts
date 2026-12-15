import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { startInstallation } from '@notrecode/federation/node'
import type { Participant } from '@notrecode/kernel/invocation'
import { modelsPlugin } from '@notrecode/models'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { poolsCreate, poolsInvite, poolsJoin, poolsLease, poolsLedger, poolsList, poolsOffer, poolsReceipts, poolsUse } from '../src/contracts.ts'
import { poolsPlugin } from '../src/index.ts'
import { as, ask, memoryUsage, scripted } from './harness.ts'

const scriptedOffer = { capacity: { _tag: 'Model' as const, provider: 'scripted', model: 'scripted/*', billing: 'api' as const } }
const modelNeed = { _tag: 'Model' as const, model: 'scripted/default' }

/** Two installations over loopback: own SQLite file, key, port and kernel each, with usage, a scripted model and pools. */
const startPair = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-pools-fed-' })
  const start = (name: string) =>
    startInstallation({ databasePath: path.join(directory, `${name}.sqlite`), plugins: [memoryUsage, modelsPlugin(), scripted(name), poolsPlugin()] })
  const a = yield* start('A')
  const b = yield* start('B')

  return { a, b }
})

/** A creates the pool, invites B's participant, B accepts and joins: the steps a person runs on each side. */
const sharedPool = (options: { readonly reciprocity?: { readonly k: number; readonly grace: number } } = {}) =>
  Effect.gen(function* () {
    const { a, b } = yield* startPair
    const alice: Participant = yield* a.participant('alice')
    const bob: Participant = yield* b.participant('bob')
    const pool = yield* a.kernel.invoke(poolsCreate, { id: 'team', ...options }).pipe(as(alice))
    const resource = pool.resource ?? assert.fail('a pool on an installation with a key has a resource id')
    const invite = yield* a.kernel.invoke(poolsInvite, { pool: 'team', grantee: bob.id }).pipe(as(alice))
    yield* b.kernel.invokeEncoded('capabilities.accept', invite.invitation).pipe(as(bob))
    const joined = yield* b.kernel.invoke(poolsJoin, { pool: resource }).pipe(as(bob))

    return { a, b, alice, bob, pool, resource, joined }
  })

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => (Exit.isFailure(exit) ? JSON.stringify(exit.cause) : assert.fail('expected a failure'))

const loopbackTimeout = 10_000

describe('pools across installations', () => {
  it.live(
    "a model call under a lease runs on the owner's installation and only the result comes back, with the owner's signed receipt",
    () =>
      Effect.gen(function* () {
        const { a, b, alice, bob, resource, joined } = yield* sharedPool()
        assert.strictEqual(joined.member.member, bob.id)
        assert.strictEqual(joined.member.installation, b.did)

        // Bob offers B's model; the account stays on B, A only gets a grant to run pools.execute there.
        const offer = yield* b.kernel.invoke(poolsOffer, { pool: resource, offer: scriptedOffer }).pipe(as(bob))
        assert.strictEqual(offer.installation, b.did)
        assert.match(offer.id, /^notre:\/\/z.+\/pool-offer\//)

        const lease = yield* a.kernel.invoke(poolsLease, { pool: 'team', need: modelNeed }).pipe(as(alice))
        assert.strictEqual(lease.offer, offer.id)
        const used = yield* a.kernel.invoke(poolsUse, { pool: 'team', lease: lease.id, use: ask('hello') }).pipe(as(alice))
        assert.strictEqual(used.output._tag === 'Model' ? used.output.result.text : null, 'B answers 1', "B's model answered")
        assert.deepInclude(used.receipt, { signer: b.did, giver: bob.id, taker: alice.id, measuredBy: 'usage.record', units: 15, verified: true })

        // The call was recorded where it ran: B's usage has it, A's does not.
        const onB = yield* b.kernel.invoke(usageReport, { groupBy: 'model' })
        const onA = yield* a.kernel.invoke(usageReport, { groupBy: 'model' })
        assert.strictEqual(
          onB.groups.reduce((sum, group) => sum + group.calls, 0),
          1,
        )
        assert.strictEqual(
          onA.groups.reduce((sum, group) => sum + group.calls, 0),
          0,
        )

        // Bob reads the ledger and receipts from B; the coordinator answers. Read by member, never by row order: the
        // coordinator sorts its rows in code-point order, and `localeCompare` collates the mixed-case base58 dids
        // differently ('S' before 'r', but 'r' before 's'), which flipped this assertion twice in a hundred and fifty runs.
        const ledger = yield* b.kernel.invoke(poolsLedger, { pool: resource }).pipe(as(bob))
        assert.deepStrictEqual(Object.fromEntries(ledger.rows.map(row => [row.member, { given: row.given, taken: row.taken }] as const)), {
          [alice.id]: { given: 0, taken: 15 },
          [bob.id]: { given: 15, taken: 0 },
        })
        assert.lengthOf(yield* b.kernel.invoke(poolsReceipts, { pool: resource }).pipe(as(bob)), 1)
        assert.isTrue((yield* b.kernel.invoke(poolsList, {}).pipe(as(bob))).some(entry => entry.remote && entry.pool.resource === resource))

        // And the other way: bob leases alice's offer from B; the call runs on A.
        yield* a.kernel.invoke(poolsOffer, { pool: 'team', offer: scriptedOffer }).pipe(as(alice))
        const bobLease = yield* b.kernel.invoke(poolsLease, { pool: resource, need: modelNeed }).pipe(as(bob))
        const back = yield* b.kernel.invoke(poolsUse, { pool: resource, lease: bobLease.id, use: ask('hi') }).pipe(as(bob))
        assert.strictEqual(back.output._tag === 'Model' ? back.output.result.text : null, 'A answers 1')
        assert.strictEqual(back.receipt.signer, a.did)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two installations with real loopback HTTP servers and a dozen signed round trips: ~0.2 s idle, past 2 s on a loaded machine.
    loopbackTimeout,
  )

  it.live(
    'reciprocity refuses a peer across the wire with the reason and the way out',
    () =>
      Effect.gen(function* () {
        const { b, bob, resource } = yield* sharedPool({ reciprocity: { k: 1, grace: 0 } })
        const refused = yield* Effect.exit(b.kernel.invoke(poolsLease, { pool: resource, need: modelNeed }).pipe(as(bob)))
        const reason = failureOf(refused)
        assert.include(reason, 'reciprocity')
        assert.include(reason, 'notre pools offer team')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two installations with real loopback HTTP servers and a dozen signed round trips: ~0.2 s idle, past 2 s on a loaded machine.
    loopbackTimeout,
  )
})
