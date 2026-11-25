import { SshTarget } from '@maocode/compute/contracts'
import { Schema } from 'effect'

const HostPath = Schema.String.check(Schema.isPattern(/^\//)).annotate({ description: 'An absolute path on the host.' })

/** Isolation engines, strongest first: three microVM engines, then containers. */
export const engineIds = ['firecracker', 'smolvm', 'microsandbox', 'gvisor', 'docker'] as const
export const EngineId = Schema.Literals(engineIds)
export type EngineId = typeof EngineId.Type

/** One optional value per engine. */
const perEngine = <S extends Schema.Top>(value: S) =>
  Schema.Struct({
    firecracker: Schema.optionalKey(value),
    smolvm: Schema.optionalKey(value),
    microsandbox: Schema.optionalKey(value),
    gvisor: Schema.optionalKey(value),
    docker: Schema.optionalKey(value),
  })

/** A machine of yours that runs microVMs (or isolated containers), reached over ssh or this machine itself. */
export const MicrovmHost = Schema.Struct({
  ...SshTarget.fields,
  /** `ssh` (default) runs every step through the ssh client; `local` runs it with /bin/sh on this machine. */
  transport: Schema.optionalKey(Schema.Literals(['ssh', 'local'])),
  /** What ssh dials (`user@host` or a ~/.ssh/config alias). Unused with transport local. */
  target: Schema.optionalKey(Schema.NonEmptyString),
  /** `spec.region` picks hosts with this region. */
  region: Schema.optionalKey(Schema.String),
  /** Where machine directories go on the host. Default `.maocode-microvm` under the login directory. */
  homeRoot: Schema.optionalKey(Schema.String),
  /** Micro-dollars per hour a machine on this host is billed at (power, amortized hardware). Default 0. */
  costMicrosPerHour: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Engine binaries that are not on the login PATH (`{ "smolvm": "/opt/smolvm/smolvm" }`). */
  binaries: Schema.optionalKey(perEngine(HostPath)),
  /** Firecracker: uncompressed guest kernel (`vmlinux`) on the host. */
  kernelImage: Schema.optionalKey(HostPath),
  /**
   * Firecracker rootless networking: the relay command on the host, as words (`["node", "/opt/maocode/relay.mjs"]`,
   * the bundled `@maocode/compute-microvm/relay-main`). Needed only on a host without passwordless sudo.
   */
  relayCommand: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  /** Firecracker: ext4 root filesystem carrying `mao` and `guest/maocode-guest-init.sh`; copied per machine. */
  rootfsImage: Schema.optionalKey(HostPath),
  /** smolvm, microsandbox, gVisor and docker: the OCI image a machine boots; it must contain the worker (`mao`). */
  image: Schema.optionalKey(Schema.String),
  /** `compute.microvm.image.build`: mke2fs (e2fsprogs 1.47+) on the host when it is not on the login PATH or in sbin. */
  mke2fs: Schema.optionalKey(HostPath),
  /** Extra arguments each engine's create step gets (`-v host:guest`, `--net-backend`, `--network`). */
  engineArgs: Schema.optionalKey(perEngine(Schema.Array(Schema.String))),
})
export type MicrovmHost = typeof MicrovmHost.Type

export const MicrovmComputeOptions = Schema.Struct({
  /** Absolute path of the ssh client (`/usr/bin/ssh`). A bare name is refused: PATH lookups are not trusted here. */
  sshPath: Schema.optionalKey(Schema.String),
  hosts: Schema.optionalKey(Schema.Array(MicrovmHost)),
  /** Seconds ssh waits to connect. Default 10. */
  connectTimeoutSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))),
  /**
   * The engines to consider, in order of preference; the first one the host fully supports wins. Default
   * `firecracker, smolvm, microsandbox, gvisor, docker` (strongest isolation first).
   */
  engines: Schema.optionalKey(Schema.Array(EngineId)),
  /** `auto` (default): any engine in `engines`. `microvm`: refuse rather than fall back to a container. `container`: containers only. */
  isolation: Schema.optionalKey(Schema.Literals(['auto', 'microvm', 'container'])),
  /**
   * Opt in to a plain docker container (shared kernel) as the last resort. Default false: secure by default, a host
   * with neither a microVM engine nor gVisor refuses with a hint; when true the machine carries a WEAK ISOLATION warning.
   */
  allowPlainDocker: Schema.optionalKey(Schema.Boolean),
  /**
   * smolvm warm pool: already-booted branches (their inherited worker stopped) kept per fork source, so `compute.fork`
   * hands one out instead of booting a branch. Filled on a source's first fork, refilled after each. Default 0 (off:
   * each slot holds RAM and its state is the source's at refill time).
   */
  warmPool: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 16 }))),
  /**
   * How many warm-pool refills run at once across all sources (each boots branches on its host). Refills run after the
   * fork returned; a failed one is reported to `health.list`. Default 2.
   */
  warmPoolRefills: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 }))),
  /**
   * Firecracker networking. `sudo`: a tap device and NAT made with `sudo -n` (the guest reaches the network). `rootless`:
   * the tap lives in a private user and network namespace (`unshare`), and the guest reaches only the coordinator through
   * the host's relay (`relayCommand`); no sudo, no jailer. `auto` (default): sudo when `sudo -n` works, else rootless.
   */
  firecrackerNetwork: Schema.optionalKey(Schema.Literals(['auto', 'sudo', 'rootless'])),
  /** Run Firecracker under its `jailer` (chroot, own uid, cgroups) when the host has it. Default true. */
  jailer: Schema.optionalKey(Schema.Boolean),
  /** The KVM device the probe checks. Default `/dev/kvm`. */
  kvmDevice: Schema.optionalKey(HostPath),
  /** Firecracker: the first two octets of the per-machine /24 tap networks (`<prefix>.<slot>.0/24`). Default `172.30`. */
  networkPrefix: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{1,3}\.\d{1,3}$/))),
  /** The worker command inside an OCI-image machine, as words; `{url}` becomes the coordinator URL. Default `["mao", "worker", "join", "{url}"]`. */
  workerCommand: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  /** The worker's directory inside the machine. Default `/tmp/maocode-worker`. */
  workerHome: Schema.optionalKey(Schema.String),
  /** Tools the worker advertises. Default `node`. */
  tools: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * `compute.microvm.image.build`: a prebuilt fleet worker bundle on this machine (one ESM file). Default: bundle
   * `@maocode/fleet/worker-main` with rolldown when an image is built.
   */
  workerBundle: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\//))),
})
export type MicrovmComputeOptions = typeof MicrovmComputeOptions.Type
