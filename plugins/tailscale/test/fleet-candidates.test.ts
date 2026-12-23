import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { fleetCandidates, fleetHostSet } from '@notrecode/fleet/contracts'
import { fleetPlugin } from '@notrecode/fleet'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { makeTailscalePlugin } from '@notrecode/tailscale'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { fakeTailscale } from './fake-tailscale.ts'
import { makeTestCoordinator } from '@notrecode/fleet/testing'

/**
 * Add a machine in the Fleet panel offers this tailnet's computers (Tailscale's Machines list, Coder's and Tailscale's
 * "add a device"): online computers only, phones and this machine left out, and a machine the fleet already knows never
 * offered again. Fixtures are synthetic (`box-a.tail0000.ts.net`, `100.64.0.x`).
 */

const fixture = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFileString(yield* path.fromFileUrl(new URL(`./fixtures/${name}`, import.meta.url)))
  })

const fleetKernel = (binary: string) =>
  Effect.gen(function* () {
    const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
    const services = yield* Layer.build(Layer.merge(Workspace.layer('/fleet-installation'), ShellJobs.layer))
    return yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator }), makeTailscalePlugin({ binary, timeoutSeconds: 5 })]).pipe(
      Effect.provide(services),
    )
  })

describe('tailscale › fleet.candidates', () => {
  it.live('offers the online tailnet computers the fleet does not know, and a missing tailscale becomes one note', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* fakeTailscale({ status: yield* fixture('status.json') })
        const kernel = yield* fleetKernel(fake.binary)
        const first = yield* kernel.invoke(fleetCandidates, {})
        assert.deepStrictEqual(first.notes, [])
        assert.deepStrictEqual(first.self, { name: 'box-a', address: '100.64.0.1' }, 'this machine is the address the coordinator can listen on')
        assert.deepStrictEqual(
          first.candidates.map(candidate => [candidate.name, candidate.address, candidate.os, candidate.source]),
          [
            ['box-b', 'box-b.tail0000.ts.net', 'linux', 'tailscale'],
            ['box-c', 'box-c.tail0000.ts.net', 'windows', 'tailscale'],
          ],
          'phone-a (iOS) and this machine (box-a) are not offered',
        )

        // A machine the fleet already knows is not one to add.
        yield* kernel.invoke(fleetHostSet, { host: 'box-b', note: 'joined by hand' })
        const second = yield* kernel.invoke(fleetCandidates, {})
        assert.deepStrictEqual(
          second.candidates.map(candidate => candidate.name),
          ['box-c'],
        )

        const missing = yield* fleetKernel('/nonexistent/tailscale')
        const degraded = yield* missing.invoke(fleetCandidates, {})
        assert.deepStrictEqual(degraded.candidates, [])
        assert.strictEqual(degraded.notes[0]?.source, 'tailscale')
      }),
    ).pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, SqlitePlatform.node({ filename: ':memory:' }))),
    ),
  )
})
