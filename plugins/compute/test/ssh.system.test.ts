import { assert, describe, it } from '@effect/vitest'
import { sshComputePlugin } from '@maocode/compute-ssh'
import { fleetRun, fleetWorkers, makeCoordinator } from '@maocode/fleet'
import { Config, Effect } from 'effect'
import { computeProvision, computeRelease } from '../src/index.ts'
import { boot, platformLayer, scratch } from './harness.ts'

/**
 * A real remote host over ssh (the user's Raspberry Pi or VPS): provision → the worker started there over ssh joins this
 * coordinator → fleet.run runs on the host → release stops it and removes its directory. The periodic check
 * `compute/ssh-real` (verification/src/checks/compute.ts, ledger CP2) probes the host, uploads a bundled worker and
 * sets these variables; `pnpm test` never runs it.
 */
const settings = Config.all({
  enabled: Config.String('MAOCODE_VERIFY_SSH').pipe(Config.withDefault('')),
  ssh: Config.String('MAOCODE_SSH_PATH').pipe(Config.withDefault('/usr/bin/ssh')),
  target: Config.String('MAOCODE_VERIFY_SSH_TARGET').pipe(Config.withDefault('')),
  /** The address the host reaches this machine at (what it sees in $SSH_CLIENT). */
  callbackHost: Config.String('MAOCODE_VERIFY_SSH_CALLBACK_HOST').pipe(Config.withDefault('')),
  node: Config.String('MAOCODE_VERIFY_SSH_NODE').pipe(Config.withDefault('')),
  worker: Config.String('MAOCODE_VERIFY_SSH_WORKER').pipe(Config.withDefault('')),
})

describe('compute-ssh on a real host', () => {
  it.live(
    'a worker started over ssh joins from the host, runs a command there and is removed on release',
    () =>
      Effect.gen(function* () {
        const env = yield* settings
        if (env.enabled !== '1') return
        const dir = yield* scratch
        const fleet = yield* makeCoordinator({ host: '0.0.0.0', leaseTtlMs: 10_000, heartbeatMs: 1_000 })
        // The coordinator listens on every interface; the host dials the address it reached us from.
        const coordinator = { ...fleet, url: fleet.url.replace('0.0.0.0', env.callbackHost) }
        const kernel = yield* boot({
          dir,
          coordinator,
          compute: { enrollTimeoutMs: 60_000 },
          adapters: [
            sshComputePlugin({
              sshPath: env.ssh,
              connectTimeoutSeconds: 10,
              hosts: [
                {
                  name: 'real',
                  target: env.target,
                  homeRoot: '.maocode-verify/machines',
                  workerCommand: [env.node, env.worker, '--url', '{url}'],
                },
              ],
            }),
          ],
        })
        const machine = yield* kernel.invoke(computeProvision, { provider: 'ssh', machineId: 'ssh-real', spec: { labels: ['remote'] } })
        assert.strictEqual(machine.state, 'ready')
        const ran = yield* kernel.invoke(fleetRun, { command: 'IFS= read -r line < hello.txt; printf "%s:%s\\n" "$line" "$(uname -m)"', labels: ['remote'] })
        assert.match(ran.result.stdout, /^hello from the workspace:(aarch64|x86_64)\n$/)
        // Printed so the periodic report records where it ran.
        yield* Effect.log(`ssh-real ran on ${ran.result.stdout.trim().split(':').at(-1) ?? ''}`)
        const released = yield* kernel.invoke(computeRelease, { machineId: 'ssh-real', confirm: true })
        assert.strictEqual(released.state, 'released')
        assert.isFalse((yield* kernel.invoke(fleetWorkers, {})).some(worker => worker.id === 'ssh-real'))
      }).pipe(Effect.scoped, Effect.provide(platformLayer)),
    // 120 s: two ssh round trips to provision, a Node boot on a Raspberry Pi, a snapshot sync and a release.
    120_000,
  )
})
