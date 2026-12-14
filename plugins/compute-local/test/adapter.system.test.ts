import { assert, describe, it } from '@effect/vitest'
import { localComputePlugin } from '../src/index.ts'
import { fleetRun, fleetWorkers } from '@notrecode/fleet'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { computeProvision, computeRelease } from '@notrecode/compute/contracts'
import { boot, coordinator, platformLayer, scratch } from '@notrecode/compute/testing'
import { Effect, FileSystem, Path } from 'effect'

const live = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.scoped(body).pipe(Effect.provide(platformLayer))

const readHello = 'IFS= read -r line < hello.txt; printf "%s\\n" "$line"'

const lifecycle = (kernel: KernelShape, provider: string, workspace: string) =>
  Effect.gen(function* () {
    const machine = yield* kernel.invoke(computeProvision, { provider, machineId: `${provider}-1`, spec: { labels: [provider] } })
    assert.deepStrictEqual([machine.state, machine.workerId], ['ready', `${provider}-1`])
    const ran = yield* kernel.invoke(fleetRun, { command: readHello, labels: [provider], workspace })
    assert.deepStrictEqual([ran.result.ranOn, ran.result.stdout], [`${provider}-1`, 'hello from the workspace\n'])
    const released = yield* kernel.invoke(computeRelease, { machineId: machine.id, confirm: true })
    assert.strictEqual(released.state, 'released')
    assert.isFalse((yield* kernel.invoke(fleetWorkers, {})).some(worker => worker.id === machine.id))

    return machine
  })

describe('compute-local on real processes', () => {
  it.live(
    'compute-local: the worker is its own OS process, joins with the token from its environment, and is gone after release',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const kernel = yield* boot({
            dir,
            coordinator: yield* coordinator,
            adapters: [localComputePlugin({ homeRoot: dir.homes, nodePath: process.execPath })],
          })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* lifecycle(kernel, 'local', dir.workspace)
          assert.isFalse(yield* fs.exists(path.join(dir.homes, 'local-1')))
        }),
      ),
    // 15 s: one Node worker process boots (~1 s, more under load) and joins over a real socket.
    15_000,
  )
})
