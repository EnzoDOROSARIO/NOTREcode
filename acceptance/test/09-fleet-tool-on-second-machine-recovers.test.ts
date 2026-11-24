import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import { assert, describe, it } from '@effect/vitest'
import { fleetEnroll, fleetPlugin, fleetRun, fleetWorkers, makeCoordinator, testsRun } from '@maocode/fleet'
import { NodeServices } from '@effect/platform-node'
import { definePlugin, Kernel } from '@maocode/kernel'
import { local, Runtime } from '@maocode/runtime'
import { ConfigProvider, Effect, Fiber, Layer, Path, PubSub, Stream } from 'effect'
import { repoRoot, spawnLongRunning } from './support/processes.ts'
import { installation, platform } from './support/installation.ts'

/** Four test files that print their name; each takes ~300 ms in its own process, so a shard is in flight when its worker dies. */
const testFiles = ['a', 'b', 'c', 'd'].map(name => ({
  path: `tests/${name}.test.mjs`,
  source: `await new Promise(resolve => setTimeout(resolve, 300))\nconsole.log('${name} passed')\n`,
}))

describe('criterion 9 (spike): a tool runs on a second machine, and a disconnected worker is recovered from', () => {
  it.live(
    'two `worker join` processes dial in over loopback: fleet.run executes on one; SIGKILL of the other mid-shard reschedules its shard after the lease expires',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const root = yield* repoRoot
        const where = yield* installation()
        const workspace = path.join(where.root, 'workspace')
        yield* Effect.forEach(testFiles, file => where.writeText(path.join(workspace, file.path), file.source), { discard: true })

        // The coordinator lives in the installation's process; heartbeat 50 ms vs lease 600 ms: only a dead worker misses 12 in a row.
        const coordinator = yield* makeCoordinator({ leaseTtlMs: 600, heartbeatMs: 50 })
        // The plugin's setup gets the platform it spawns and hashes with, the way an entry point wires a capability.
        const fleet = fleetPlugin({ coordinator })
        const fleetWithPlatform = definePlugin({
          id: fleet.id,
          version: fleet.version,
          operations: fleet.operations ?? [],
          setup: Effect.provide(fleet.setup, Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom)),
        })
        const runtime = local({ project: null, pluginLoad: 'off', plugins: [fleetWithPlatform] }).pipe(
          Layer.provide(Layer.mergeAll(platform, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: where.home } })))),
        )

        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* Effect.ignore((yield* Runtime).recovery)
          // What `mao op run fleet.enroll` prints for the other machine.
          const enrollment = yield* kernel.invoke(fleetEnroll, {})
          const join = (workerId: string) =>
            spawnLongRunning(
              'node',
              [path.join(root, 'plugins/fleet/src/worker-main.ts'), '--url', enrollment.url, '--id', workerId, '--home', path.join(where.root, workerId)],
              { cwd: where.root, env: { MAOCODE_ENROLLMENT_TOKEN: enrollment.token } },
            )
          const first = yield* join('worker-1')
          yield* join('worker-2')
          yield* coordinator.awaitWorkers(2)
          assert.deepStrictEqual((yield* kernel.invoke(fleetWorkers, {})).map(worker => worker.id).sort(), ['worker-1', 'worker-2'])

          // A tool on the second machine: the workspace snapshot is shipped, the command runs in the worker's copy.
          const ran = yield* kernel.invoke(fleetRun, { command: 'pwd && ls tests', workerId: 'worker-2', workspace })
          assert.strictEqual(ran.result.ranOn, 'worker-2')
          assert.strictEqual(ran.result.exitCode, 0)
          assert.include(ran.result.stdout, path.join(where.root, 'worker-2'), 'it ran inside worker-2’s materialized snapshot, not here')
          assert.include(ran.result.stdout, 'a.test.mjs')

          // Recovery: kill worker-1 while it runs a shard; its lease expires and worker-2 runs the shard again.
          const events = yield* PubSub.subscribe(coordinator.events)
          const lost = yield* PubSub.subscribe(coordinator.events)
          const running = yield* Effect.forkChild(
            kernel.invoke(testsRun, { workspace, files: testFiles.map(file => ({ path: file.path, historicalMs: 300 })), localSlots: 1, placement: 'remote' }),
          )
          yield* Stream.fromSubscription(events).pipe(
            Stream.filter(event => event._tag === 'ShardDispatched' && event.workerId === 'worker-1'),
            Stream.runHead,
          )
          yield* first.kill('SIGKILL')
          const run = yield* Fiber.join(running)
          const workerLost = yield* Stream.fromSubscription(lost).pipe(
            Stream.filter(event => event._tag === 'WorkerLost'),
            Stream.runHead,
          )
          assert.isTrue(workerLost._tag === 'Some' && workerLost.value._tag === 'WorkerLost' && workerLost.value.workerId === 'worker-1')
          assert.isTrue(workerLost._tag === 'Some' && workerLost.value._tag === 'WorkerLost' && workerLost.value.reason.startsWith('lease expired'))
          assert.isAtLeast(run.rescheduledShards, 1)
          assert.strictEqual(run.ranLocallyAfterLoss, 0, 'the surviving worker took the shard; nothing fell back here')
          assert.deepStrictEqual(
            run.results.map(result => [result.path, result.exitCode, result.output.trim()]),
            testFiles.map(file => [file.path, 0, `${path.basename(file.path, '.test.mjs')} passed`]),
            'every file ran exactly once to completion',
          )
          assert.isTrue(run.results.every(result => result.ranOn === 'worker-2' || result.ranOn === 'worker-1'))
          assert.deepStrictEqual(
            (yield* kernel.invoke(fleetWorkers, {})).map(worker => worker.id),
            ['worker-2'],
          )
        }).pipe(Effect.provide(runtime))
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(platform, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom))),
    // Two worker OS processes (~1 s each from source, more under load), a snapshot sync and one lease expiry.
    30_000,
  )
})
