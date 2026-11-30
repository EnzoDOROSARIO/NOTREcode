import { assert, describe, it } from '@effect/vitest'
import { computeGet, computeList, computeProviders, computeProvision, computeRelease } from '@maocode/compute/contracts'
import { fleetEnroll, fleetRun, fleetWorkers, testsPlan, testsRun } from '@maocode/fleet/contracts'
import { pairingAccept } from '@maocode/pairing/contracts'
import { relayPair } from '@maocode/relay/contracts'
import { adminOperations, exposureOf, toolsExposure } from '../src/index.ts'

/**
 * What one credential reaches, as `grantOf` (packages/runtime/src/server.ts) builds it: the expanded `server.expose`,
 * plus the generation's tool ids that `adminOperations` does not subtract. `@tools` is what a paired phone, a relay
 * device and any `server.expose: ['@tools']` client carry.
 */
const toolsTokenGrant = (expose: ReadonlyArray<string>, tools: ReadonlyArray<string>) => {
  const admin = new Set(adminOperations)
  return new Set([...exposureOf(expose), ...tools.filter(operation => !admin.has(operation))])
}

/**
 * Running commands on this machine, spending money or machine time, and deciding whom this installation pairs with.
 * Each one is a `Tool` entry in no static group — `fleet.run`/`fleet.enroll`/`tests.run` (plugins/fleet/src/plugin.ts),
 * `compute.provision`/`compute.release` (plugins/compute/src/exposures.ts), `processes.shutdown`
 * (plugins/mcp/src/harness-exposures.ts), `relay.pair` (plugins/relay/src/plugin.ts) and `pairing.accept`
 * (plugins/pairing/src/plugin.ts) — so a `@tools` token reached them, and until T1 did so through a device grant too.
 * `checks.run` and `processes.start` are the precedent: work that runs here is the owner's.
 */
const ownerOnly: ReadonlyArray<string> = [
  fleetRun.id,
  fleetEnroll.id,
  testsRun.id,
  computeProvision.id,
  computeRelease.id,
  'processes.shutdown',
  relayPair.id,
  pairingAccept.id,
]

/** The reads beside them: a `@tools` token keeps every one. */
const reads: ReadonlyArray<string> = [fleetWorkers.id, testsPlan.id, computeList.id, computeGet.id, computeProviders.id, 'processes.list']

describe('running, spending and pairing this installation away', () => {
  it('is @admin, never a group a default, UI or guest credential carries', () => {
    const admin = new Set(adminOperations)
    assert.deepStrictEqual(
      ownerOnly.filter(operation => !admin.has(operation)),
      [],
      'these run a command here, spend money or decide whom this machine trusts: add each to adminOperations',
    )
    const groups = ['@default', '@ui', '@guest'].flatMap(group => exposureOf(['@default', group]))
    assert.deepStrictEqual(
      ownerOnly.filter(operation => groups.includes(operation)),
      [],
      'a default, UI or guest credential carries none of them',
    )
  })

  it('is never handed to a token that serves @default and @tools, which is how a paired client reaches it', () => {
    const grant = toolsTokenGrant(['@default', toolsExposure], ownerOnly)
    assert.deepStrictEqual(
      ownerOnly.filter(operation => grant.has(operation)),
      [],
      'each of these reached a @tools token: adminOperations must subtract it from every exposed tool',
    )
  })

  it('leaves the reads beside them on @tools: listing workers, planning tests, machines and processes stay served', () => {
    const grant = toolsTokenGrant(['@default', toolsExposure], [...ownerOnly, ...reads])
    for (const operation of reads) {
      assert.notInclude(adminOperations, operation, `${operation} reads, so it stays out of adminOperations`)
      assert.isTrue(grant.has(operation), `a @tools token reached ${operation} before this change and still must`)
    }
  })
})
