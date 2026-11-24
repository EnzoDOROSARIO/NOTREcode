import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { computePlugin, computeProviders, computeProvision } from '@maocode/compute'
import { makeKernel } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { firecrackerComputePlugin, type FirecrackerComputeOptions, type MicrovmHost, MicrovmScripts, microvmProbe } from '../src/index.ts'

const host: MicrovmHost = { name: 'pi', target: 'me@pi', kernelImage: '/srv/vmlinux', rootfsImage: '/srv/rootfs.ext4', image: 'ghcr.io/me/mao:1' }

/** A Linux host with everything Firecracker needs; each case removes what it is about. */
const complete = MicrovmScripts.parseProbe({
  host,
  stdout: [
    'kvm=yes',
    'os=Linux',
    'arch=aarch64',
    'firecracker=/usr/local/bin/firecracker',
    'jailer=/usr/local/bin/jailer',
    'smolvm=',
    'microsandbox=',
    'docker=/usr/bin/docker',
    'runsc=',
    'curl=/usr/bin/curl',
    'ip=/usr/sbin/ip',
    'iptables=/usr/sbin/iptables',
    'kernel=yes',
    'rootfs=yes',
    'sudo=yes',
  ].join('\n'),
})
type Probe = typeof complete
const noKvm: Probe = { ...complete, kvm: 'no', sudo: null }
const mac: Probe = { ...noKvm, os: 'Darwin', arch: 'arm64', binaries: { ...noKvm.binaries, firecracker: null, smolvm: '/opt/smolvm/smolvm' } }
const decide = (probe: Probe, options: FirecrackerComputeOptions = {}, image: string | undefined = host.image) =>
  MicrovmScripts.decide({ probe, host, options, image })
const chosen = (decision: ReturnType<typeof decide>) =>
  decision._tag === 'Chosen' ? { engine: decision.engine, ...decision.isolation } : { engine: 'refused', kind: '', via: '', warning: decision.hint }

describe('microvm engine choice', () => {
  it('reads the probe lines, keeping only absolute paths as found binaries', () => {
    assert.deepStrictEqual(
      [complete.os, complete.kvm, complete.binaries.firecracker, complete.binaries.smolvm, complete.sudo],
      ['Linux', 'yes', '/usr/local/bin/firecracker', null, true],
    )
  })

  it('prefers a jailed Firecracker microVM on a complete Linux KVM host, and runs it unjailed with jailer: false', () => {
    assert.deepStrictEqual(chosen(decide(complete)), { engine: 'firecracker', kind: 'microvm', via: 'firecracker+jailer', warning: null })
    assert.strictEqual(chosen(decide(complete, { jailer: false })).via, 'firecracker')
  })

  it('on Apple Silicon picks smolvm (libkrun, no /dev/kvm), and microsandbox when smolvm is absent', () => {
    assert.deepStrictEqual(chosen(decide(mac)), { engine: 'smolvm', kind: 'microvm', via: 'smolvm (libkrun)', warning: null })
    const msb = decide({ ...mac, binaries: { ...mac.binaries, smolvm: null, microsandbox: '/opt/msb' } })
    assert.strictEqual(chosen(msb).engine, 'microsandbox')
    assert.deepStrictEqual(
      decide(mac)
        .reports.find(report => report.engine === 'firecracker')
        ?.missing.slice(0, 2),
      ['Linux (Firecracker runs only on Linux with KVM)', 'the firecracker binary'],
    )
  })

  it('without a microVM engine falls back to gVisor when docker has runsc, and says why in a warning', () => {
    const gvisor = chosen(decide({ ...noKvm, binaries: { ...noKvm.binaries, runsc: '/usr/local/bin/runsc' }, dockerRuntimes: ['runc', 'runsc'] }))
    assert.deepStrictEqual([gvisor.engine, gvisor.kind, gvisor.via], ['gvisor', 'gvisor', 'docker+runsc'])
    assert.include(gvisor.warning ?? '', 'no microVM engine is usable (firecracker: missing KVM')
  })

  it('falls back to plain docker only with a WEAK ISOLATION warning naming the gVisor fix, and refuses with allowPlainDocker: false', () => {
    const plain = chosen(decide(noKvm))
    assert.deepStrictEqual([plain.engine, plain.kind], ['docker', 'container'])
    assert.include(plain.warning ?? '', 'WEAK ISOLATION')
    assert.include(plain.warning ?? '', 'gvisor.dev')
    const unregistered = chosen(decide({ ...noKvm, binaries: { ...noKvm.binaries, runsc: '/usr/bin/runsc' } }))
    assert.include(unregistered.warning ?? '', 'runsc install')
    const refused = decide(noKvm, { allowPlainDocker: false })
    assert.strictEqual(refused._tag, 'Refused')
    assert.include(refused._tag === 'Refused' ? refused.hint : '', 'docker: missing allowPlainDocker: true')
  })

  it('names every missing Firecracker piece, refuses with isolation: microvm, keeps to containers with isolation: container, honours engines order', () => {
    const bare: Probe = {
      ...complete,
      kvm: 'denied',
      binaries: { ...complete.binaries, firecracker: null, curl: null, iptables: null },
      kernelImage: false,
      sudo: false,
    }
    const refused = decide(bare, { isolation: 'microvm' })
    assert.strictEqual(refused._tag, 'Refused')
    assert.deepStrictEqual(
      refused.reports.map(report => report.engine),
      ['firecracker', 'smolvm', 'microsandbox'],
    )
    assert.deepStrictEqual(refused.reports[0]?.missing, [
      'access to /dev/kvm for the user (add it to the kvm group)',
      'the firecracker binary',
      'the kernel image /srv/vmlinux',
      'curl (to hand the token over through MMDS)',
      'iptables (NAT for the guest)',
      'passwordless sudo for the tap device and NAT (sudo -n)',
    ])
    assert.strictEqual(chosen(decide(complete, { isolation: 'container' })).engine, 'docker')
    assert.strictEqual(chosen(decide(complete, { engines: ['docker', 'firecracker'] })).engine, 'docker')
    const imageless = MicrovmScripts.decide({ probe: mac, host, options: {}, image: undefined })
    assert.include(imageless.reports.find(report => report.engine === 'smolvm')?.missing.join() ?? '', 'an OCI image with mao')
  })
})

describe('microvm host scripts', () => {
  it('the probe only reads: uname, test and command -v, plus docker info and sudo -n true behind their conditions', () => {
    const probe = MicrovmScripts.probe({ kvmDevice: '/dev/kvm', host: { ...host, binaries: { smolvm: '/opt/smolvm/smolvm' } } })
    assert.include(probe, `if [ -e '/dev/kvm' ]; then if [ -r '/dev/kvm' ] && [ -w '/dev/kvm' ]`)
    assert.include(probe, `t_smolvm=''; if [ -x '/opt/smolvm/smolvm' ]; then t_smolvm='/opt/smolvm/smolvm'; fi`)
    assert.include(probe, 't_microsandbox=$(command -v msb 2>/dev/null)')
    assert.include(probe, `if [ -f '/srv/vmlinux' ]; then echo kernel=yes; fi`)
    assert.include(probe, 'if [ -n "$t_runsc" ] && [ -n "$t_docker" ]; then')
    assert.include(probe, 'if [ "$kvm" = yes ] && [ -n "$t_firecracker" ]; then if sudo -n true')
    assert.notMatch(probe, /\b(?:rm|mkdir|ip link|iptables -|install|apt)\b/)
  })

  it('Firecracker: the token reaches MMDS through the printf builtin and curl stdin only; the jailer chroots firecracker', () => {
    const script = MicrovmScripts.startFirecracker({
      root: "/srv/it's/vm",
      home: "/srv/it's",
      machineId: 'vm-1',
      firecracker: '/usr/local/bin/firecracker',
      jailer: '/usr/local/bin/jailer',
      curl: '/usr/bin/curl',
      coordinatorUrl: 'ws://10.0.0.2:7341',
      slots: 2,
      tools: ['node'],
      labels: ['a"b'],
    })
    assert.include(script, `cd '/srv/it'"'"'s/vm' || exit 1`)
    assert.include(script, 'IFS= read -r token || exit 1')
    assert.include(script, `exec sudo -n '/usr/local/bin/jailer' --id 'vm-1' --exec-file '/usr/local/bin/firecracker' --uid "$(id -u)" --gid "$(id -g)"`)
    assert.include(script, `'"a\\"b"' "$token" | '/usr/bin/curl' --silent --show-error --fail --unix-socket fc.sock -X PUT`)
    assert.notInclude(script, 'MAOCODE_ENROLLMENT_TOKEN')
    assert.strictEqual(MicrovmScripts.vmRoot({ home: '/h/vm-1', machineId: 'vm-1', jailed: true }), '/h/vm-1/jail/firecracker/vm-1/root')
  })

  it('Firecracker destroy removes NAT, tap and slot before the directory, and is a no-op when the directory is gone', () => {
    const script = MicrovmScripts.destroyFirecracker({ home: '/h/vm-1', root: '/h/vm-1/vm', slots: '/h/slots', jailed: false, networkPrefix: '172.30' })
    const lines = script.split('\n')
    assert.strictEqual(lines[1], `if [ ! -d '/h/vm-1' ]; then exit 0; fi`)
    assert.include(script, 'sudo -n iptables -t nat -D POSTROUTING -s 172.30."$slot".0/24 -j MASQUERADE 2>/dev/null')
    assert.isBelow(
      lines.findIndex(line => line.includes('ip link del')),
      lines.findIndex(line => line.startsWith("/bin/rm -rf '/h/vm-1'")),
    )
  })

  it('smolvm: the token goes through --secret-env from the shell environment; a fork stops the worker it inherited', () => {
    const start = MicrovmScripts.startSmolvm({ smolvm: '/opt/smolvm', name: 'maocode-m1', command: ['mao', 'worker', 'join', 'ws://h:1'] }).split('\n')
    assert.deepStrictEqual(start.slice(0, 2), ['IFS= read -r MAOCODE_ENROLLMENT_TOKEN || exit 1', 'export MAOCODE_ENROLLMENT_TOKEN'])
    assert.include(start[2] ?? '', `machine exec --name 'maocode-m1' --detach --secret-env MAOCODE_ENROLLMENT_TOKEN=MAOCODE_ENROLLMENT_TOKEN -- '/bin/sh' '-c'`)
    const fork = MicrovmScripts.forkSmolvm({ homeRoot: '/h', machineId: 'm1-f1', smolvm: '/opt/smolvm', parent: 'maocode-m1', name: 'maocode-m1-f1' })
    assert.include(fork, `"$S" machine branch --from 'maocode-m1' --name 'maocode-m1-f1' --branchable --no-wait-ready`)
    assert.include(fork, 'read -r pid < "${MAOCODE_GUEST_RUN:-/tmp}/maocode-worker.pid"; kill "$pid"')
  })

  it('microsandbox: the token goes through msb exec stdin into a 0600 guest file the worker shell reads and removes', () => {
    const lines = MicrovmScripts.startMicrosandbox({ msb: '/opt/msb', name: 'maocode-m1', command: ['mao'] }).split('\n')
    assert.include(lines[1] ?? '', `printf '%s\\n' "$token" | '/opt/msb' exec 'maocode-m1' -- /bin/sh -c 'umask 077;`)
    assert.include(lines[2] ?? '', 'rm -f /tmp/.maocode-enrollment; export MAOCODE_ENROLLMENT_TOKEN')
    // The only use of the token is the printf builtin feeding msb's stdin.
    assert.strictEqual(lines.join('\n').split('$token').length, 2)
  })

  it('containers: the token is in docker’s environment, never its argv', () => {
    const script = MicrovmScripts.startContainer({
      docker: '/usr/bin/docker',
      name: 'maocode-c1',
      runArguments: ['run', '--env', 'MAOCODE_ENROLLMENT_TOKEN', '--runtime', 'runsc', 'img'],
    })
    assert.deepStrictEqual(script.split('\n'), [
      'IFS= read -r MAOCODE_ENROLLMENT_TOKEN || exit 1',
      'export MAOCODE_ENROLLMENT_TOKEN',
      `'/usr/bin/docker' rm --force 'maocode-c1' >/dev/null 2>&1`,
      `exec '/usr/bin/docker' 'run' '--env' 'MAOCODE_ENROLLMENT_TOKEN' '--runtime' 'runsc' 'img'`,
    ])
  })
})

describe('microvm unconfigured', () => {
  it.live('is listed as not configured, and provisioning or probing fails with a recovery hint', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-compute-microvm-' })
      const services = yield* Layer.build(node({ filename: path.join(dir, 'db.sqlite') }))
      const kernel = yield* makeKernel([computePlugin(), firecrackerComputePlugin({ hosts: [{ name: 'box', target: 'me@box' }] })]).pipe(
        Effect.provideContext(services),
      )
      const [info] = yield* kernel.invoke(computeProviders, {})
      assert.deepStrictEqual([info?.provider, info?.configured], ['microvm', false])
      assert.include(info?.hint ?? '', 'sshPath must be an absolute path')
      const error = yield* Effect.flip(kernel.invoke(computeProvision, { provider: 'microvm' }))
      assert.deepStrictEqual(
        [error._tag, error._tag === 'ComputeNotConfigured' && error.hint.includes('fleet.compute.microvm')],
        ['ComputeNotConfigured', true],
      )
      const probeError = yield* Effect.flip(kernel.invoke(microvmProbe, {}))
      assert.include(probeError.hint, 'transport')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
