import { ComputeFailure, Isolation } from '@maocode/compute/contracts'
import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'
import { EngineId } from './options.ts'

const Found = Schema.NullOr(Schema.String).annotate({ description: 'Absolute path on the host, or null when missing.' })

/** Whether one engine can run on a host, and what it lacks. */
export const EngineReport = Schema.Struct({ engine: EngineId, usable: Schema.Boolean, missing: Schema.Array(Schema.String) })
export type EngineReport = typeof EngineReport.Type

/** What one host offers, read without changing anything on it. */
export const HostProbe = Schema.Struct({
  host: Schema.String,
  transport: Schema.Literals(['ssh', 'local']),
  reachable: Schema.Boolean,
  /** Why the host could not be probed (ssh failure), with what to do. */
  error: Schema.NullOr(Schema.String),
  /** `uname -s` and `uname -m`. */
  os: Schema.NullOr(Schema.String),
  arch: Schema.NullOr(Schema.String),
  /** `yes`: the KVM device exists and the user can open it; `denied`: it exists but is not readable and writable. */
  kvm: Schema.Literals(['yes', 'no', 'denied']),
  binaries: Schema.Struct({
    firecracker: Found,
    jailer: Found,
    smolvm: Found,
    microsandbox: Found,
    docker: Found,
    runsc: Found,
    curl: Found,
    ip: Found,
    iptables: Found,
    unshare: Found,
  }),
  /** Docker runtimes, read only when `runsc` is installed (to see whether it is registered). */
  dockerRuntimes: Schema.Array(Schema.String),
  /** Passwordless sudo (`sudo -n true`), checked only when Firecracker is otherwise possible: its tap device needs it. */
  sudo: Schema.NullOr(Schema.Boolean),
  /** Whether unprivileged user namespaces work (`unshare -rn true`), checked only when Firecracker lacks sudo: rootless networking needs them. */
  userns: Schema.NullOr(Schema.Boolean),
  kernelImage: Schema.Boolean,
  rootfsImage: Schema.Boolean,
  /** Every engine considered, in preference order. */
  engines: Schema.Array(EngineReport),
  /** The engine `compute.provision --provider microvm` would use here, and its isolation; null when it would refuse. */
  engine: Schema.NullOr(EngineId),
  isolation: Schema.NullOr(Isolation),
  /** Whether that engine can fork a running machine (`compute.fork`). */
  canFork: Schema.Boolean,
  refusal: Schema.NullOr(Schema.String),
})
export type HostProbe = typeof HostProbe.Type

export const microvmProbe = defineOperation({
  id: 'compute.microvm.probe',
  kind: 'query',
  description:
    'Probes the configured microVM hosts (over ssh, or this machine) without changing anything: OS, KVM, firecracker, smolvm, microsandbox, docker and gVisor, and which engine and isolation compute.provision --provider microvm would choose on each.',
  input: Schema.Struct({ host: Schema.optionalKey(Schema.String.annotate({ description: 'Only this host (its name). Default: every host.' })) }),
  output: Schema.Array(HostProbe),
  error: ComputeFailure,
})

export const operations = [microvmProbe] as const
