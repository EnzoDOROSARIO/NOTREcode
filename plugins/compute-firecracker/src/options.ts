import { SshTarget } from '@maocode/compute/ssh'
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
  /** Firecracker: ext4 root filesystem carrying `mao` and `guest/maocode-guest-init.sh`; copied per machine. */
  rootfsImage: Schema.optionalKey(HostPath),
  /** smolvm, microsandbox, gVisor and docker: the OCI image a machine boots; it must contain the worker (`mao`). */
  image: Schema.optionalKey(Schema.String),
  /** Extra arguments each engine's create step gets (`-v host:guest`, `--net-backend`, `--network`). */
  engineArgs: Schema.optionalKey(perEngine(Schema.Array(Schema.String))),
})
export type MicrovmHost = typeof MicrovmHost.Type

export const FirecrackerComputeOptions = Schema.Struct({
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
  /** Whether the last resort may be a plain docker container (shared kernel). Default true, with a warning on the machine. */
  allowPlainDocker: Schema.optionalKey(Schema.Boolean),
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
})
export type FirecrackerComputeOptions = typeof FirecrackerComputeOptions.Type
