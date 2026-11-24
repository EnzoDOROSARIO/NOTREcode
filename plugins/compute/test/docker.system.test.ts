import { assert, describe, it } from '@effect/vitest'
import { dockerComputePlugin } from '@maocode/compute-docker'
import { makeCoordinator } from '@maocode/fleet'
import { fleetRun, fleetWorkers } from '@maocode/fleet'
import { Config, Effect, Path } from 'effect'
import { computeProvision, computeRelease } from '../src/index.ts'
import { boot, platformLayer, scratch } from './harness.ts'

/**
 * A real container on the local docker daemon (Docker, OrbStack): provision → the worker in the container joins →
 * fleet.run runs inside it → release removes the container. It pulls or reuses an image and spends minutes of machine
 * time, so it runs only from `pnpm run verify:periodic --only compute/docker-real` (which sets MAOCODE_VERIFY_DOCKER=1),
 * never from `pnpm test` or `test:system`.
 */
const settings = Config.all({
  enabled: Config.String('MAOCODE_VERIFY_DOCKER').pipe(Config.withDefault('')),
  docker: Config.String('MAOCODE_DOCKER_PATH').pipe(Config.withDefault('/usr/local/bin/docker')),
  image: Config.String('MAOCODE_DOCKER_IMAGE').pipe(Config.withDefault('node:24-trixie')),
})

describe('compute-docker on a real daemon', () => {
  it.live(
    'a container worker joins through host.docker.internal, runs a command and is removed on release',
    () =>
      Effect.gen(function* () {
        const env = yield* settings
        if (env.enabled !== '1') return
        const path = yield* Path.Path
        const repo = path.resolve(import.meta.dirname, '..', '..', '..')
        const dir = yield* scratch
        // The container dials the host, so the coordinator listens beyond loopback; the adapter rewrites 0.0.0.0.
        const fleet = yield* makeCoordinator({ host: '0.0.0.0', leaseTtlMs: 10_000, heartbeatMs: 1_000 })
        const kernel = yield* boot({
          dir,
          coordinator: fleet,
          compute: { enrollTimeoutMs: 120_000 },
          adapters: [
            dockerComputePlugin({
              dockerPath: env.docker,
              image: env.image,
              runArgs: ['--volume', `${repo}:/repo:ro`],
              command: ['node', '/repo/plugins/fleet/src/worker-main.ts', '--url', '{url}'],
            }),
          ],
        })
        const machine = yield* kernel.invoke(computeProvision, { provider: 'docker', machineId: 'docker-real', spec: { labels: ['container'] } })
        assert.strictEqual(machine.state, 'ready')
        const ran = yield* kernel.invoke(fleetRun, { command: 'IFS= read -r line < hello.txt; printf "%s:%s\\n" "$line" "$(uname -s)"', labels: ['container'] })
        assert.strictEqual(ran.result.stdout, 'hello from the workspace:Linux\n')
        const released = yield* kernel.invoke(computeRelease, { machineId: 'docker-real', confirm: true })
        assert.strictEqual(released.state, 'released')
        assert.isFalse((yield* kernel.invoke(fleetWorkers, {})).some(worker => worker.id === 'docker-real'))
      }).pipe(Effect.scoped, Effect.provide(platformLayer)),
    // 180 s: a container start, a Node boot inside it, and possibly an image pull.
    180_000,
  )
})
