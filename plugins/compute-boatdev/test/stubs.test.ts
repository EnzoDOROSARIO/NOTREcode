import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { computePlugin, computeProviders, computeProvision } from '@maocode/compute'
import { sshComputePlugin } from '@maocode/compute-ssh'
import { makeKernel } from '@maocode/kernel'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { boatdevComputePlugin } from '../src/index.ts'

const kernelWithStubs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-compute-stubs-' })
  const services = yield* Layer.build(SqlitePlatform.node({ filename: path.join(dir, 'db.sqlite') }))
  return yield* makeKernel([computePlugin(), boatdevComputePlugin(), sshComputePlugin({ sshPath: 'ssh' })]).pipe(Effect.provideContext(services))
})

describe('unconfigured providers', () => {
  it.live('are listed with a hint, and provisioning them fails with ComputeNotConfigured instead of a dead end', () =>
    Effect.gen(function* () {
      const kernel = yield* kernelWithStubs
      const providers = yield* kernel.invoke(computeProviders, {})
      assert.deepStrictEqual(
        providers.map(provider => [provider.provider, provider.configured]).sort(([left], [right]) => String(left).localeCompare(String(right))),
        [
          ['boatdev', false],
          ['ssh', false],
        ],
      )
      assert.include(providers.find(provider => provider.provider === 'ssh')?.hint ?? '', 'sshPath must be an absolute path')
      for (const provider of ['boatdev', 'ssh']) {
        const error = yield* Effect.flip(kernel.invoke(computeProvision, { provider }))
        assert.strictEqual(error._tag, 'ComputeNotConfigured')
        assert.isTrue(error._tag === 'ComputeNotConfigured' && error.hint.length > 20)
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
