import { type ComputeAdapter, notConfigured, registerAdapter } from '@maocode/compute/adapter'
import { ComputeFailure, type ComputeSpec, type Isolation, type ProviderInfo } from '@maocode/compute/contracts'
import { Shell } from '@maocode/compute/shell'
import { Ssh } from '@maocode/compute/ssh'
import { contribute, definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, Option, Redacted, Schema } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { type HostProbe, microvmProbe, operations } from './contracts.ts'
import { microvmExposures } from './exposures.ts'
import { EngineId, type MicrovmComputeOptions, type MicrovmHost } from './options.ts'
import { MicrovmScripts, type Probed } from './scripts.ts'

/** Everything `start`, `fork` and `destroy` need, decided once at create time. */
const Handle = Schema.fromJsonString(
  Schema.Struct({
    engine: EngineId,
    host: Schema.String,
    /** Absolute machine directory on the host. */
    home: Schema.String,
    /** The engine's CLI on the host: firecracker, smolvm, msb or docker. */
    binary: Schema.String,
    /** The VM, sandbox or container name. */
    name: Schema.String,
    image: Schema.NullOr(Schema.String),
    /** Firecracker only. */
    jailer: Schema.NullOr(Schema.String),
    jailed: Schema.Boolean,
    curl: Schema.NullOr(Schema.String),
    slots: Schema.NullOr(Schema.String),
    network: Schema.optionalKey(Schema.NullOr(Schema.Literals(['sudo', 'rootless']))),
  }),
)
type Handle = typeof Handle.Type
const encodeHandle = Schema.encodeSync(Handle)
const decodeHandle = Schema.decodeUnknownOption(Handle)

/** Enrollment tokens are hex; anything else is refused before it is written into a guest's metadata. */
const tokenShape = /^[A-Za-z0-9_-]{16,512}$/

const provider = 'microvm'
const configHint =
  'Set fleet.compute.microvm: { "enabled": true, "sshPath": "/usr/bin/ssh", "hosts": [{ "name": "box", "target": "me@box", "image": "<OCI image with mao>" }] } — or a host with "transport": "local" — (mao config edit), then retry.'

const describeInfo = (options: MicrovmComputeOptions, configured: boolean, hint: string | null): ProviderInfo => ({
  provider,
  description:
    'MicroVMs on a machine you own (this one or one over ssh): Firecracker on Linux with KVM, smolvm or microsandbox (libkrun, also on Apple Silicon), else a gVisor or — with a warning — plain docker container. compute.get shows the isolation chosen; smolvm and microsandbox machines can be forked.',
  configured,
  hint,
  costMicrosPerHour: Math.max(0, ...(options.hosts ?? []).map(host => host.costMicrosPerHour ?? 0)),
  supports: ['cpu', 'memoryMb', 'image', 'region', 'labels', 'idleTtlMs'],
})

const vmName = (machineId: string) => `maocode-${machineId}`
const valueOf = (stdout: string, key: string) =>
  stdout
    .split('\n')
    .find(line => line.startsWith(`${key}=`))
    ?.slice(key.length + 1)

/** `<prefix>` when the names are exactly `<prefix>-0` … `<prefix>-<n-1>` (how smolvm names a batch), else undefined. */
const commonBatchPrefix = (names: ReadonlyArray<string>) => {
  const prefix = names[0]?.replace(/-0$/, '')
  return prefix !== undefined && names.every((name, index) => name === `${prefix}-${index}`) ? prefix : undefined
}

const unreachable = (host: MicrovmHost, error: string): HostProbe => ({
  host: host.name,
  transport: host.transport ?? 'ssh',
  reachable: false,
  error,
  os: null,
  arch: null,
  kvm: 'no',
  binaries: {
    firecracker: null,
    jailer: null,
    smolvm: null,
    microsandbox: null,
    docker: null,
    runsc: null,
    curl: null,
    ip: null,
    iptables: null,
    unshare: null,
  },
  dockerRuntimes: [],
  sudo: null,
  userns: null,
  kernelImage: false,
  rootfsImage: false,
  engines: [],
  engine: null,
  isolation: null,
  canFork: false,
  refusal: 'unreachable',
})

/**
 * Provider `microvm`: microVMs on hosts you own, reached over the shared ssh layer or run on this machine. `create`
 * probes the host and picks the first engine it fully supports, strongest isolation first (Firecracker, smolvm,
 * microsandbox, gVisor, docker with a WEAK ISOLATION warning), and reports the choice on the machine. `start` hands the
 * one-time token over through stdin: Firecracker's MMDS, smolvm's `--secret-env`, a 0600 guest file for microsandbox,
 * the docker CLI's environment. smolvm and microsandbox machines can be forked (`compute.fork`). Durability, idle
 * release and cost accounting come from the compute plugin.
 */
export const microvmComputePlugin = (options: MicrovmComputeOptions = {}) =>
  definePlugin({
    id: 'compute-microvm',
    version: '2.0.0',
    operations,
    setup: Effect.gen(function* () {
      const hosts = options.hosts ?? []
      const sshPath = options.sshPath
      const exposures = [exposeTools({ name: 'compute-microvm', entries: microvmExposures })].map(whenLoaded)
      const refuse = (hint: string) => [
        ...registerAdapter(notConfigured(describeInfo(options, false, hint))),
        contribute(microvmProbe).impl({
          name: 'hosts',
          run: () => Effect.fail(new ComputeFailure({ message: 'compute-microvm is not configured', hint })),
        }),
        ...exposures,
      ]
      if (hosts.length === 0) return refuse(`no hosts are configured. ${configHint}`)
      const sshHosts = hosts.filter(host => (host.transport ?? 'ssh') === 'ssh')
      if (sshHosts.length > 0 && (sshPath === undefined || !sshPath.startsWith('/')))
        return refuse(`sshPath must be an absolute path (got ${sshPath ?? 'nothing'}). ${configHint}`)
      const targetless = sshHosts.find(host => host.target === undefined)
      if (targetless !== undefined) return refuse(`host ${targetless.name} uses ssh but has no target. ${configHint}`)

      const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>()
      const connectTimeoutSeconds = options.connectTimeoutSeconds ?? 10
      const tools = options.tools ?? ['node']
      const kvmDevice = options.kvmDevice ?? '/dev/kvm'
      const networkPrefix = options.networkPrefix ?? '172.30'
      const workerCommand = options.workerCommand ?? ['mao', 'worker', 'join', '{url}']
      const workerHome = options.workerHome ?? '/tmp/maocode-worker'
      const warmPool = options.warmPool ?? 0

      /** One script on a host: through ssh, or `/bin/sh -c` here for a local host. Secrets only ever travel on stdin. */
      const exec = (input: { readonly host: MicrovmHost; readonly script: string; readonly what: string; readonly stdin?: Redacted.Redacted<string> }) => {
        const failureHint = `Look at the logs in the machine directory under ${input.host.homeRoot ?? '.maocode-microvm'} on ${input.host.name} (firecracker.log, create.log), or \`docker logs\`.`
        const target = input.host.target
        const run =
          (input.host.transport ?? 'ssh') === 'local' || target === undefined || sshPath === undefined
            ? Shell.run({
                command: '/bin/sh',
                args: ['-c', input.script],
                stdin: input.stdin,
                timeoutMs: 300_000,
                what: `${input.host.name}: ${input.what}`,
                hint: failureHint,
              }).pipe(Effect.flatMap(outcome => Shell.requireSuccess(outcome, `${input.host.name}: ${input.what}`, failureHint)))
            : Ssh.run({
                sshPath,
                connectTimeoutSeconds,
                host: { ...input.host, target },
                script: input.script,
                what: input.what,
                stdin: input.stdin,
                failureHint,
                timeoutMs: 300_000,
              })
        return run.pipe(Effect.provideContext(services), Effect.withSpan('microvm host run', { attributes: { host: input.host.name, what: input.what } }))
      }

      const judge = (host: MicrovmHost, probed: Probed, image: string | undefined) => {
        const decision = MicrovmScripts.decide({ probe: probed, host, options, image })
        const result: HostProbe = {
          ...probed,
          engines: [...decision.reports],
          engine: decision._tag === 'Chosen' ? decision.engine : null,
          isolation: decision._tag === 'Chosen' ? decision.isolation : null,
          canFork: decision._tag === 'Chosen' && MicrovmScripts.forkEngines.includes(decision.engine),
          refusal: decision._tag === 'Refused' ? `${decision.reason}. ${decision.hint}` : null,
        }
        return { result, decision }
      }
      const probeHost = (host: MicrovmHost, image: string | undefined) =>
        Effect.gen(function* () {
          const outcome = yield* exec({ host, script: MicrovmScripts.probe({ kvmDevice, host }), what: 'probe the host' })
          const judged = judge(host, MicrovmScripts.parseProbe({ host, stdout: outcome.stdout }), image)
          yield* Effect.annotateCurrentSpan({ host: host.name, kvm: judged.result.kvm, engine: judged.result.engine ?? 'none' })
          return judged
        }).pipe(Effect.withSpan('microvm host probe', { attributes: { host: host.name } }))

      const homeRootOf = (name: string) => hosts.find(host => host.name === name)?.homeRoot ?? '.maocode-microvm'
      const hostNamed = (name: string) =>
        Option.match(Option.fromUndefinedOr(hosts.find(host => host.name === name)), {
          onNone: () =>
            Effect.fail(
              new ComputeFailure({
                message: `microVM host ${name} is no longer configured`,
                hint: `Add ${name} back to fleet.compute.microvm.hosts, or remove the machine on that host by hand.`,
              }),
            ),
          onSome: Effect.succeed,
        })
      const handleOf = (handle: string) =>
        Option.match(decodeHandle(handle), {
          onNone: () =>
            Effect.fail(new ComputeFailure({ message: `unreadable microVM machine handle ${handle}`, hint: 'Release the machine and provision a new one.' })),
          onSome: Effect.succeed,
        })
      const homeFrom = (stdout: string, what: string) =>
        Option.match(Option.fromUndefinedOr(valueOf(stdout, 'home')), {
          onNone: () =>
            Effect.fail(
              new ComputeFailure({ message: `${what} did not report the machine directory`, hint: 'Run the step by hand on the host to see its output.' }),
            ),
          onSome: Effect.succeed,
        })

      const create = (input: { readonly machineId: string; readonly spec: ComputeSpec }) =>
        Effect.gen(function* () {
          const candidates = input.spec.region === undefined ? hosts : hosts.filter(host => host.region === input.spec.region)
          const host = candidates[0]
          if (host === undefined)
            return yield* new ComputeFailure({
              message: `no microVM host in region ${input.spec.region ?? ''}`,
              hint: `Configured regions: ${[...new Set(hosts.map(candidate => candidate.region ?? '(none)'))].join(', ')}. Pick one, or add a host with that region.`,
            })
          const homeRoot = host.homeRoot ?? '.maocode-microvm'
          const image = input.spec.image ?? host.image
          const judged = yield* probeHost(host, image)
          const decision = judged.decision
          if (decision._tag === 'Refused') return yield* new ComputeFailure({ message: decision.reason, hint: decision.hint })
          const binaries = judged.result.binaries
          const name = vmName(input.machineId)
          const extra = host.engineArgs?.[decision.engine] ?? []
          const base = { engine: decision.engine, host: host.name, name, image: image ?? null, jailer: null, jailed: false, curl: null, slots: null }
          const created = (handle: Handle, isolation: Isolation) => ({ handle: encodeHandle(handle), isolation })
          if (decision.engine === 'firecracker') {
            const outcome = yield* exec({
              host,
              script: MicrovmScripts.createFirecracker({
                homeRoot,
                machineId: input.machineId,
                host,
                jailed: decision.jailed,
                cpu: input.spec.cpu ?? 1,
                memoryMb: input.spec.memoryMb ?? 1024,
                networkPrefix,
                network: decision.network,
              }),
              what: 'create the Firecracker microVM (rootfs copy, tap device, NAT)',
            })
            const home = yield* homeFrom(outcome.stdout, 'creating the microVM')
            return created(
              {
                ...base,
                home,
                binary: binaries.firecracker ?? 'firecracker',
                jailer: decision.jailed ? binaries.jailer : null,
                jailed: decision.jailed,
                network: decision.network,
                curl: binaries.curl,
                slots: `${home.slice(0, home.lastIndexOf('/'))}/slots`,
              },
              decision.isolation,
            )
          }
          if (decision.engine === 'smolvm' || decision.engine === 'microsandbox') {
            const binary = (decision.engine === 'smolvm' ? binaries.smolvm : binaries.microsandbox) ?? decision.engine
            const shared = { homeRoot, machineId: input.machineId, name, image: image ?? '', cpu: input.spec.cpu, memoryMb: input.spec.memoryMb, extra }
            const script =
              decision.engine === 'smolvm'
                ? MicrovmScripts.createSmolvm({ ...shared, smolvm: binary })
                : MicrovmScripts.createMicrosandbox({ ...shared, msb: binary })
            const outcome = yield* exec({ host, script, what: `create the ${decision.engine} microVM` })
            return created({ ...base, home: yield* homeFrom(outcome.stdout, `creating the ${decision.engine} microVM`), binary }, decision.isolation)
          }
          const outcome = yield* exec({
            host,
            script: MicrovmScripts.createContainer({ homeRoot, machineId: input.machineId }),
            what: 'create the machine directory',
          })
          return created(
            { ...base, home: yield* homeFrom(outcome.stdout, 'creating the machine directory'), binary: binaries.docker ?? 'docker' },
            decision.isolation,
          )
        })

      const fork = (input: {
        readonly machineId: string
        readonly from: { readonly machineId: string; readonly handle: string }
        readonly spec: ComputeSpec
      }) =>
        Effect.gen(function* () {
          const parent = yield* handleOf(input.from.handle)
          const host = yield* hostNamed(parent.host)
          if (parent.engine !== 'smolvm' && parent.engine !== 'microsandbox')
            return yield* new ComputeFailure({
              message: `machine ${input.from.machineId} runs on ${parent.engine}, which cannot fork`,
              hint: `Fork machines on a smolvm or microsandbox host (mao compute microvm probe shows canFork), or provision a fresh machine instead.`,
            })
          const homeRoot = host.homeRoot ?? '.maocode-microvm'
          const name = vmName(input.machineId)
          const shared = { homeRoot, machineId: input.machineId, parent: parent.name, name }
          const script =
            parent.engine === 'smolvm'
              ? MicrovmScripts.forkSmolvm({ ...shared, smolvm: parent.binary, poolSize: warmPool })
              : MicrovmScripts.forkMicrosandbox({ ...shared, msb: parent.binary })
          const outcome = yield* exec({ host, script, what: `fork ${parent.name} with ${parent.engine}` })
          // A warm-pool slot keeps the name it was held under.
          const handle: Handle = { ...parent, name: valueOf(outcome.stdout, 'vm') ?? name, home: yield* homeFrom(outcome.stdout, `forking ${parent.name}`) }
          return { handle: encodeHandle(handle), isolation: MicrovmScripts.isolationOf(parent.engine, false) }
        })

      /** Rootless: the guest dials the tap address on the coordinator's port; the host relay forwards to the real one. */
      const rootlessUrl = (coordinatorUrl: string) => {
        const url = new URL(coordinatorUrl)
        const port = url.port === '' ? (url.protocol === 'wss:' ? 443 : 80) : Number(url.port)
        return {
          port,
          relay: `tcp:${url.hostname.replace(/^\[|\]$/g, '')}:${port}`,
          guest: `${url.protocol}//${networkPrefix}.0.1:${port}${url.pathname}${url.search}`,
        }
      }

      /** The engine's start script for one machine; the token itself arrives later, on stdin. */
      const startScript = (input: {
        readonly handle: Handle
        readonly machineId: string
        readonly spec: ComputeSpec
        readonly coordinatorUrl: string
        readonly host: MicrovmHost
        readonly command: ReadonlyArray<string>
        readonly slots: number
        readonly labels: ReadonlyArray<string>
      }) => {
        const handle = input.handle
        switch (handle.engine) {
          case 'firecracker':
            return MicrovmScripts.startFirecracker({
              root: MicrovmScripts.vmRoot({ home: handle.home, machineId: input.machineId, jailed: handle.jailed }),
              home: handle.home,
              machineId: input.machineId,
              firecracker: handle.binary,
              jailer: handle.jailer,
              curl: handle.curl ?? 'curl',
              coordinatorUrl: handle.network === 'rootless' ? rootlessUrl(input.coordinatorUrl).guest : input.coordinatorUrl,
              rootless:
                handle.network === 'rootless'
                  ? {
                      relay: input.host.relayCommand ?? ['mao-microvm-relay'],
                      coordinator: rootlessUrl(input.coordinatorUrl).relay,
                      tapAddress: `${networkPrefix}.0.1`,
                      port: rootlessUrl(input.coordinatorUrl).port,
                    }
                  : null,
              slots: input.slots,
              tools,
              labels: input.labels,
            })
          case 'smolvm':
            return MicrovmScripts.startSmolvm({ smolvm: handle.binary, name: handle.name, command: input.command })
          case 'microsandbox':
            return MicrovmScripts.startMicrosandbox({ msb: handle.binary, name: handle.name, command: input.command })
          case 'gvisor':
          case 'docker':
            return MicrovmScripts.startContainer({
              docker: handle.binary,
              name: handle.name,
              runArguments: Shell.containerRun({
                name: handle.name,
                machineId: input.machineId,
                cpu: input.spec.cpu,
                memoryMb: input.spec.memoryMb,
                extra: [...(handle.engine === 'gvisor' ? ['--runtime', 'runsc'] : []), ...(input.host.engineArgs?.[handle.engine] ?? [])],
                image: handle.image ?? '',
                command: Shell.withUrl(workerCommand, input.coordinatorUrl),
                flags: Shell.workerFlags({ machineId: input.machineId, home: workerHome, slots: input.slots, tools, labels: input.labels }),
              }),
            })
        }
      }

      const destroyScript = (handle: Handle, machineId: string) => {
        switch (handle.engine) {
          case 'firecracker':
            return MicrovmScripts.destroyFirecracker({
              home: handle.home,
              root: MicrovmScripts.vmRoot({ home: handle.home, machineId, jailed: handle.jailed }),
              slots: handle.slots ?? `${handle.home}/../slots`,
              jailed: handle.jailed,
              networkPrefix,
            })
          case 'smolvm':
            return MicrovmScripts.destroySmolvm({
              smolvm: handle.binary,
              name: handle.name,
              home: handle.home,
              pool: MicrovmScripts.poolDir(homeRootOf(handle.host), handle.name),
            })
          case 'microsandbox':
            return MicrovmScripts.destroyMicrosandbox({ msb: handle.binary, name: handle.name, home: handle.home })
          case 'gvisor':
          case 'docker':
            return MicrovmScripts.destroyContainer({ docker: handle.binary, name: handle.name, home: handle.home })
        }
      }

      const adapter: ComputeAdapter = {
        info: describeInfo(options, true, null),
        create,
        fork,
        forkBatch: input =>
          Effect.gen(function* () {
            const parent = yield* handleOf(input.from.handle)
            const host = yield* hostNamed(parent.host)
            const names = input.machineIds.map(vmName)
            const prefix = commonBatchPrefix(names)
            // A warm pool hands out held slots one fork at a time; a batch would bypass it.
            if (parent.engine === 'smolvm' && prefix !== undefined && warmPool === 0)
              yield* exec({
                host,
                script: MicrovmScripts.forkBatchSmolvm({ smolvm: parent.binary, parent: parent.name, prefix, count: names.length }),
                what: `batch-fork ${parent.name}`,
              })
            if (parent.engine === 'microsandbox')
              yield* exec({
                host,
                script: MicrovmScripts.forkBatchMicrosandbox({ msb: parent.binary, parent: parent.name, names }),
                what: `batch-fork ${parent.name}`,
              })
          }),
        start: input =>
          Effect.gen(function* () {
            const handle = yield* handleOf(input.handle)
            const host = yield* hostNamed(handle.host)
            if (!tokenShape.test(Redacted.value(input.token)))
              return yield* new ComputeFailure({
                message: 'the enrollment token has an unexpected shape',
                hint: 'Check that the fleet plugin issues hex tokens (fleet.enroll), then provision again.',
              })
            const labels = input.spec.labels ?? []
            const slots = input.spec.cpu ?? 1
            const command = [
              ...Shell.withUrl(workerCommand, input.coordinatorUrl),
              ...Shell.workerFlags({ machineId: input.machineId, home: workerHome, slots, tools, labels }),
            ]
            const script = startScript({
              handle,
              machineId: input.machineId,
              spec: input.spec,
              coordinatorUrl: input.coordinatorUrl,
              host,
              command,
              slots,
              labels,
            })
            yield* exec({ host, script, what: `start the worker (${handle.engine})`, stdin: input.token })
          }),
        destroy: input =>
          Effect.gen(function* () {
            if (input.handle === null) return
            const handle = yield* handleOf(input.handle)
            const host = yield* hostNamed(handle.host)
            const script = destroyScript(handle, input.machineId)
            yield* exec({ host, script, what: `destroy the ${handle.engine} machine` })
          }),
      }

      const probe = (input: typeof microvmProbe.input.Type) =>
        Effect.gen(function* () {
          const selected = input.host === undefined ? hosts : hosts.filter(host => host.name === input.host)
          if (selected.length === 0)
            return yield* new ComputeFailure({
              message: `no microVM host named ${input.host ?? ''}`,
              hint: `Configured hosts: ${hosts.map(host => host.name).join(', ')}.`,
            })
          return yield* Effect.forEach(
            selected,
            host =>
              probeHost(host, host.image).pipe(
                Effect.map(judged => judged.result),
                Effect.catch(error => Effect.succeed(unreachable(host, `${error.message}. ${error.hint}`))),
              ),
            { concurrency: 4 },
          )
        })

      return [...registerAdapter(adapter), contribute(microvmProbe).impl({ name: 'hosts', run: probe }), ...exposures]
    }),
  })
