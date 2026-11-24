import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { computePlugin, computeProviders, computeProvision } from '@maocode/compute'
import { makeKernel } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { firecrackerComputePlugin } from '../src/index.ts'

describe('compute-firecracker (stub)', () => {
  it.live('is listed as not configured and refuses to provision with a recovery hint', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-compute-firecracker-' })
      const services = yield* Layer.build(node({ filename: path.join(dir, 'db.sqlite') }))
      const kernel = yield* makeKernel([computePlugin(), firecrackerComputePlugin()]).pipe(Effect.provideContext(services))
      const [info] = yield* kernel.invoke(computeProviders, {})
      assert.deepStrictEqual([info?.provider, info?.configured], ['firecracker', false])
      assert.include(info?.hint ?? '', 'KVM')
      const error = yield* Effect.flip(kernel.invoke(computeProvision, { provider: 'firecracker' }))
      assert.deepStrictEqual([error._tag, error._tag === 'ComputeNotConfigured' && error.hint.includes('compute-ssh')], ['ComputeNotConfigured', true])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
