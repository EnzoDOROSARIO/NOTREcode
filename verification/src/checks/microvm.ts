import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/** `name=user@host` entries: `MAOCODE_VERIFY_MICROVM_HOSTS`, else the Pi of CP2 and the VPS behind `VPS_DEPLOY_HOST`. */
const hostsOf = (env: Readonly<Record<string, string | undefined>>) => {
  const explicit = env['MAOCODE_VERIFY_MICROVM_HOSTS'] ?? ''
  if (explicit !== '') return explicit
  const pi = env['MAOCODE_VERIFY_SSH_TARGET'] ?? env['MULTI_HOST_SSH_TARGET']
  const vps = env['VPS_DEPLOY_HOST']
  return [...(pi === undefined ? [] : [`pi=${pi}`]), ...(vps === undefined ? [] : [`vps=deploy@${vps}`])].join(',')
}

/**
 * `plans/17-verification-debt.md` CP5: compute-firecracker against the user's own hosts, read-only. Runs
 * `plugins/compute/test/microvm-real.system.test.ts`, which probes each host over ssh (BatchMode, ConnectTimeout 5)
 * and reports KVM, the binaries, and the isolation `compute.provision --provider firecracker` would choose. It never
 * installs or starts anything; a full microVM lifecycle on a real host stays debt until a host has firecracker, a guest
 * kernel and a rootfs.
 */
export const microvmReal: Check = {
  id: 'compute/microvm-real',
  title: 'compute-firecracker probes your own hosts read-only and reports the isolation each would get (microVM, gVisor, docker)',
  cost: 'machine',
  ledger: 'CP5',
  requires: {
    binaries: ['ssh', 'pnpm'],
    note: 'MAOCODE_VERIFY_MICROVM_HOSTS (name=user@host,…), else MAOCODE_VERIFY_SSH_TARGET / MULTI_HOST_SSH_TARGET and VPS_DEPLOY_HOST; keys in the ssh agent',
  },
  run: context =>
    Effect.gen(function* () {
      const hosts = hostsOf(context.env)
      if (hosts === '') return Checks.skipped('no host: set MAOCODE_VERIFY_MICROVM_HOSTS to name=user@host[,…]')
      const result = yield* Commands.run({
        command: 'pnpm',
        args: ['exec', 'vitest', 'run', 'plugins/compute/test/microvm-real.system.test.ts', '--project', 'system'],
        cwd: context.repoRoot,
        env: { MAOCODE_VERIFY_MICROVM: '1', MAOCODE_VERIFY_MICROVM_HOSTS: hosts },
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `the microVM probe run exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      const lines = `${result.stdout}\n${result.stderr}`.match(/microvm-real [^"\n]+/gu) ?? []
      if (lines.length === 0) return Checks.skipped('the probe test printed no host line (was MAOCODE_VERIFY_MICROVM passed through?)')
      if (lines.every(line => line.includes('reachable=false')))
        return Checks.skipped(`no host reachable without a prompt: ${lines.map(line => line.replace(/^microvm-real /u, '')).join(' | ')}`)
      return Checks.passed(`probed ${lines.length} host(s) read-only`, lines.join('\n'))
    }),
}
