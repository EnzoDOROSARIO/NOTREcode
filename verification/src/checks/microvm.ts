import { Effect, Path } from 'effect'
import { build } from 'rolldown'
import { type Check, CheckFailure, Checks } from '../check.ts'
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
 * `plans/17-verification-debt.md` CP5: compute-microvm against the user's own hosts, read-only. Runs
 * `plugins/compute/test/microvm-real.system.test.ts`, which probes each host over ssh (BatchMode, ConnectTimeout 5)
 * and reports KVM, the binaries, and the engine and isolation `compute.provision --provider microvm` would choose. It never
 * installs or starts anything (the lifecycle is `compute/microvm-lifecycle`).
 */
export const microvmReal: Check = {
  id: 'compute/microvm-real',
  title: 'compute-microvm probes your own hosts read-only and reports the isolation each would get (microVM, gVisor, docker)',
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

const sshOptions = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8']

/** Where the check keeps everything on the host; removed at the end, also when the run fails. */
const hostDir = '.cache/maocode-fc-check'

/** Pinned so the check is reproducible: the release that booted on the Pi 4 and the newest published CI kernel. */
const firecrackerVersion = 'v1.18.0'
const kernelPath = 'firecracker-ci/v1.15/ARCH/vmlinux-6.1.155'

/** Read-only: the gate's numbers, the user's Node (for the relay and the guest), whether KVM and user namespaces work. */
const gateScript = [
  'printf "home=%s\\narch=%s\\ncpus=%s\\n" "$HOME" "$(uname -m)" "$(nproc)"',
  'printf "load=%s\\n" "$(cut -d " " -f 1 /proc/loadavg)"',
  'printf "mem_available_mb=%s\\n" "$(awk \'/MemAvailable/ { print int($2 / 1024) }\' /proc/meminfo)"',
  'printf "disk_free_mb=%s\\n" "$(df -Pm "$HOME" | awk \'NR == 2 { print $4 }\')"',
  'if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then echo kvm=yes; else echo kvm=no; fi',
  'for node in "$HOME"/.local/share/fnm/node-versions/v2[2-9]*/installation/bin/node "$(command -v node)"; do [ -x "$node" ] && printf "node=%s\\n" "$node"; done',
].join('; ')

/** Downloads firecracker and the kernel and builds a busybox + Node rootfs with the worker, all under `hostDir`. */
const prepareScript = (node: string) =>
  [
    'set -e',
    `D="$HOME/${hostDir}"`,
    'cd "$D"',
    'arch=$(uname -m)',
    `if [ ! -x firecracker ]; then curl -fsSL -o fc.tgz "https://github.com/firecracker-microvm/firecracker/releases/download/${firecrackerVersion}/firecracker-${firecrackerVersion}-$arch.tgz"; tar -xzf fc.tgz; cp "release-${firecrackerVersion}-$arch/firecracker-${firecrackerVersion}-$arch" firecracker; rm -rf fc.tgz release-*; fi`,
    `if [ ! -f vmlinux ]; then curl -fsSL -o vmlinux "https://s3.amazonaws.com/spec.ccfc.min/${kernelPath.replace('ARCH', '$arch')}"; fi`,
    'rm -rf rootfs rootfs.ext4',
    'mkdir -p rootfs/bin rootfs/sbin rootfs/proc rootfs/sys rootfs/dev rootfs/tmp rootfs/usr/local/bin rootfs/opt/maocode',
    'copy() { cp -L "$1" "$2"; for lib in $(ldd "$1" | grep -oE "/[^ ]+[.]so[^ ]*"); do mkdir -p "rootfs$(dirname "$lib")"; cp -L "$lib" "rootfs$lib"; done; }',
    'copy /usr/bin/busybox rootfs/bin/busybox',
    `copy ${node} rootfs/opt/maocode/node`,
    'ln -s busybox rootfs/bin/sh',
    // The guest init reads MMDS with Node when the rootfs has no curl.
    'ln -s /opt/maocode/node rootfs/usr/local/bin/node',
    'cp worker.mjs rootfs/opt/maocode/worker.mjs',
    'cp maocode-guest-init.sh rootfs/sbin/init',
    // `mao worker join <url> …` → the bundled worker's `--url <url> …`.
    `printf '#!/bin/sh\\nshift 2\\nurl=$1\\nshift\\nexec /opt/maocode/node /opt/maocode/worker.mjs --url "$url" "$@"\\n' > rootfs/usr/local/bin/mao`,
    'chmod +x rootfs/sbin/init rootfs/usr/local/bin/mao',
    '/sbin/mke2fs -q -t ext4 -d rootfs rootfs.ext4 512M',
    'rm -rf rootfs',
    'du -sm "$D" | cut -f 1',
  ].join('\n')

/** Stops whatever still runs from `hostDir`, removes it, then counts what is left: processes, the directory, tap devices. */
const cleanupScript = [
  `D="$HOME/${hostDir}"`,
  'pkill -f "$D" 2>/dev/null; sleep 1; pkill -9 -f "$D" 2>/dev/null',
  'rm -rf "$D"',
  'printf "processes=%s\\n" "$(pgrep -f "$D" | wc -l)"',
  'if [ -e "$D" ]; then echo directory=kept; else echo directory=gone; fi',
  'printf "taps=%s\\n" "$(ip -o link show | grep -c mvm)"',
].join('; ')

const bundle = (input: string, outFile: string) =>
  Effect.tryPromise({
    try: () => build({ input, platform: 'node', output: { file: outFile, format: 'esm', minify: true }, write: true, logLevel: 'warn' }),
    catch: error =>
      new CheckFailure({
        message: `bundling ${input} failed: ${error instanceof Error ? error.message : String(error)}`,
        hint: 'Run the package tests to see whether the entry itself is broken.',
      }),
  })

const valueOf = (text: string, key: string) => new RegExp(`^${key}=(\\S+)`, 'mu').exec(text)?.[1]

/**
 * `plans/17-verification-debt.md` CP6: a real Firecracker microVM through the `microvm` provider on your own host
 * (`MAOCODE_VERIFY_FC_TARGET`, else the CP2 target). Gate first, read-only: it skips with the numbers unless the host has
 * KVM, Node 22+, ≥1 GB available memory, ≥3 GB free disk and a load below half its cores. Then everything goes under
 * `~/.cache/maocode-fc-check` (no system package, no sudo, no profile change): the firecracker release binary, the CI
 * guest kernel, a busybox + Node rootfs with the bundled worker, and the bundled relay. It runs
 * `plugins/compute/test/microvm-lifecycle.system.test.ts` (rootless network: provision → enroll through MMDS →
 * fleet.run in the guest → release), then removes the directory and checks that no process, tap or file is left.
 */
export const microvmLifecycle: Check = {
  id: 'compute/microvm-lifecycle',
  title: 'compute-microvm boots a real Firecracker microVM on your host, its worker enrolls and runs a command, and nothing is left',
  cost: 'machine',
  ledger: 'CP6',
  requires: {
    binaries: ['ssh', 'scp', 'pnpm'],
    note: 'MAOCODE_VERIFY_FC_TARGET (or MAOCODE_VERIFY_SSH_TARGET / MULTI_HOST_SSH_TARGET): a Linux host with KVM, Node 22+, unprivileged user namespaces, and a route back to this machine',
  },
  run: context =>
    Effect.gen(function* () {
      const target = context.env['MAOCODE_VERIFY_FC_TARGET'] ?? context.env['MAOCODE_VERIFY_SSH_TARGET'] ?? context.env['MULTI_HOST_SSH_TARGET'] ?? ''
      if (target === '') return Checks.skipped('no host: set MAOCODE_VERIFY_FC_TARGET to user@host')
      const ssh = context.env['MAOCODE_SSH_PATH'] ?? '/usr/bin/ssh'
      const scp = context.env['MAOCODE_SCP_PATH'] ?? '/usr/bin/scp'
      const remote = (script: string, timeoutMs: number) => Commands.run({ command: ssh, args: ['-4', ...sshOptions, target, script], timeoutMs })

      const gate = yield* remote(`${gateScript}; printf "client=%s\\n" "$SSH_CLIENT"`, 30_000)
      if (gate.exitCode !== 0) return Checks.skipped(`${target} is not reachable without a prompt (exit ${gate.exitCode})`)
      const numbers = {
        cpus: Number(valueOf(gate.stdout, 'cpus') ?? '1'),
        load: Number(valueOf(gate.stdout, 'load') ?? '99'),
        memory: Number(valueOf(gate.stdout, 'mem_available_mb') ?? '0'),
        disk: Number(valueOf(gate.stdout, 'disk_free_mb') ?? '0'),
      }
      const summary = `available memory ${numbers.memory} MB, free disk ${numbers.disk} MB, load ${numbers.load} on ${numbers.cpus} cores`
      if (numbers.memory < 1_024 || numbers.disk < 3_072 || numbers.load > numbers.cpus / 2)
        return Checks.skipped(`${target} resources are tight (${summary}; needs ≥1024 MB, ≥3072 MB, load ≤ cores/2)`)
      if (valueOf(gate.stdout, 'kvm') !== 'yes') return Checks.skipped(`${target} has no usable /dev/kvm`)
      const node = valueOf(gate.stdout, 'node')
      const home = valueOf(gate.stdout, 'home')
      const client = context.env['MAOCODE_VERIFY_FC_CALLBACK_HOST'] ?? /^client=(\S+)/mu.exec(gate.stdout)?.[1]
      if (node === undefined || home === undefined || client === undefined) return Checks.skipped(`${target} did not report Node 22+, $HOME or $SSH_CLIENT`)
      const dir = `${home}/${hostDir}`

      const cleanup = remote(cleanupScript, 60_000)
      return yield* Effect.gen(function* () {
        const path = yield* Path.Path
        const local = yield* Commands.tempDirectory('maocode-fc-check-')
        yield* bundle(path.join(context.repoRoot, 'plugins', 'fleet', 'src', 'worker-main.ts'), path.join(local, 'worker.mjs'))
        yield* bundle(path.join(context.repoRoot, 'plugins', 'compute-microvm', 'src', 'relay-main.ts'), path.join(local, 'relay.mjs'))
        const made = yield* remote(`mkdir -p ${hostDir}`, 30_000)
        yield* Checks.requireThat(made.exitCode === 0, `could not create ~/${hostDir} on ${target}`, Checks.tail(made.stdout, made.stderr))
        const copy = yield* Commands.run({
          command: scp,
          args: [
            ...sshOptions,
            '-q',
            path.join(local, 'worker.mjs'),
            path.join(local, 'relay.mjs'),
            path.join(context.repoRoot, 'plugins', 'compute-microvm', 'guest', 'maocode-guest-init.sh'),
            `${target}:${hostDir}/`,
          ],
          timeoutMs: 120_000,
        })
        yield* Checks.requireThat(copy.exitCode === 0, `could not copy the bundles to ${target}`, Checks.tail(copy.stdout, copy.stderr))
        const prepared = yield* remote(prepareScript(node), 600_000)
        yield* Checks.requireThat(
          prepared.exitCode === 0,
          `preparing firecracker, the kernel and the rootfs on ${target} failed`,
          Checks.tail(prepared.stdout, prepared.stderr),
        )

        const result = yield* Commands.run({
          command: 'pnpm',
          args: ['exec', 'vitest', 'run', 'plugins/compute/test/microvm-lifecycle.system.test.ts', '--project', 'system'],
          cwd: context.repoRoot,
          env: {
            MAOCODE_VERIFY_FC: '1',
            MAOCODE_VERIFY_FC_TARGET: target,
            MAOCODE_VERIFY_FC_CALLBACK_HOST: client,
            MAOCODE_VERIFY_FC_DIR: dir,
            MAOCODE_VERIFY_FC_NODE: node,
          },
          timeoutMs: 420_000,
        })
        yield* Checks.requireThat(
          result.exitCode === 0,
          `the Firecracker lifecycle on ${target} exited ${result.exitCode}`,
          Checks.tail(result.stdout, result.stderr, 30),
        )
        yield* Checks.requireThat(/\b1 passed\b/u.test(result.stdout), 'the run did not report the lifecycle test passing', Checks.quote(result.stdout, 12))
        const ran = /fc-real ran in guest kernel (\S+)/u.exec(`${result.stdout}\n${result.stderr}`)?.[1] ?? '?'
        const left = yield* cleanup
        const leftovers = `${left.stdout.trim().split('\n').join(', ')}`
        yield* Checks.requireThat(
          /processes=0/u.test(left.stdout) && /directory=gone/u.test(left.stdout) && /taps=0/u.test(left.stdout),
          `leftovers on ${target}: ${leftovers}`,
        )
        return Checks.passed(
          `a rootless Firecracker ${firecrackerVersion} microVM on ${target} (guest kernel ${ran}) enrolled through MMDS, ran fleet.run and was released; gate: ${summary}; prepared ${prepared.stdout.trim().split('\n').at(-1) ?? '?'} MB; after cleanup: ${leftovers}`,
          Checks.quote(result.stdout, 8),
        )
      }).pipe(Effect.ensuring(Effect.ignore(cleanup)))
    }),
}
