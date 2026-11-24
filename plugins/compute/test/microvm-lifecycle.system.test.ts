import { assert, describe, it } from '@effect/vitest'
import { microvmComputePlugin } from '@maocode/compute-microvm'
import { fleetRun, fleetWorkers, makeCoordinator } from '@maocode/fleet'
import { Config, Effect } from 'effect'
import { computeProvision, computeRelease } from '../src/index.ts'
import { boot, platformLayer, scratch } from './harness.ts'

/**
 * A real Firecracker microVM on a real host, through the `microvm` provider over ssh: provision (rootless network:
 * tap in a user namespace, coordinator through the host relay) → the worker inside the VM enrolls from MMDS → fleet.run
 * runs in the guest → release stops the VM and its relays. The periodic check `compute/microvm-lifecycle`
 * (verification/src/checks/microvm.ts, ledger CP6) prepares the host under a temporary directory, sets these
 * variables and removes everything afterwards; `pnpm test` never runs it.
 */
const settings = Config.all({
  enabled: Config.String('MAOCODE_VERIFY_FC').pipe(Config.withDefault('')),
  ssh: Config.String('MAOCODE_SSH_PATH').pipe(Config.withDefault('/usr/bin/ssh')),
  target: Config.String('MAOCODE_VERIFY_FC_TARGET').pipe(Config.withDefault('')),
  callbackHost: Config.String('MAOCODE_VERIFY_FC_CALLBACK_HOST').pipe(Config.withDefault('')),
  /** The prepared directory on the host (absolute): firecracker, vmlinux, rootfs.ext4, relay.mjs. */
  dir: Config.String('MAOCODE_VERIFY_FC_DIR').pipe(Config.withDefault('')),
  /** Node on the host, for the relay. */
  node: Config.String('MAOCODE_VERIFY_FC_NODE').pipe(Config.withDefault('')),
})

describe('microvm provider: a real Firecracker microVM', () => {
  it.live(
    'boots a rootless Firecracker VM over ssh, its worker enrolls through MMDS, runs fleet.run in the guest, and release removes it',
    () =>
      Effect.gen(function* () {
        const env = yield* settings
        if (env.enabled !== '1') return
        const fleet = yield* makeCoordinator({ host: '0.0.0.0', leaseTtlMs: 10_000, heartbeatMs: 1_000 })
        const coordinator = { ...fleet, url: fleet.url.replace('0.0.0.0', env.callbackHost) }
        const kernel = yield* boot({
          dir: yield* scratch,
          coordinator,
          compute: { enrollTimeoutMs: 120_000 },
          adapters: [
            microvmComputePlugin({
              sshPath: env.ssh,
              connectTimeoutSeconds: 10,
              engines: ['firecracker'],
              isolation: 'microvm',
              firecrackerNetwork: 'rootless',
              hosts: [
                {
                  name: 'real',
                  target: env.target,
                  homeRoot: `${env.dir}/machines`,
                  binaries: { firecracker: `${env.dir}/firecracker` },
                  kernelImage: `${env.dir}/vmlinux`,
                  rootfsImage: `${env.dir}/rootfs.ext4`,
                  relayCommand: [env.node, `${env.dir}/relay.mjs`],
                },
              ],
            }),
          ],
        })
        const machine = yield* kernel.invoke(computeProvision, {
          provider: 'microvm',
          machineId: 'fc-real',
          spec: { cpu: 1, memoryMb: 512, labels: ['firecracker'] },
        })
        assert.deepStrictEqual([machine.state, machine.isolation?.via], ['ready', 'firecracker (rootless)'])
        const ran = yield* kernel.invoke(fleetRun, {
          command: 'IFS= read -r line < hello.txt; printf "%s|%s|%s\\n" "$line" "$(uname -r)" "$(cat /proc/cpuinfo | grep -c ^processor)"',
          labels: ['firecracker'],
        })
        assert.match(ran.result.stdout, /^hello from the workspace\|6\.1\.\d+\+?\|1\n$/)
        // Printed so the periodic report records what the guest was.
        yield* Effect.log(`fc-real ran in guest kernel ${ran.result.stdout.trim().split('|')[1] ?? ''} on ${ran.result.ranOn}`)
        const released = yield* kernel.invoke(computeRelease, { machineId: 'fc-real', confirm: true })
        assert.strictEqual(released.state, 'released')
        assert.isFalse((yield* kernel.invoke(fleetWorkers, {})).some(worker => worker.id === 'fc-real'))
      }).pipe(Effect.scoped, Effect.provide(platformLayer)),
    // 240 s: ssh round trips, a rootfs copy on an SD card, a microVM boot and a Node worker start on a Raspberry Pi.
    240_000,
  )
})
