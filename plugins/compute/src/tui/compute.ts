import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { type Machine, Machine as MachineSchema, type ProviderInfo, ProviderInfo as ProviderInfoSchema } from '../contracts.ts'

/** `compute.get` takes a machine id: the one thing a machine row's key sends. */
const MachineRef = Schema.Struct({ machineId: Schema.String })

/** A machine row's key; a provider row names no machine, so `d` there says what to press instead of asking for one. */
const machineIdOf = (row: ScreenRow) => {
  const data = row.data
  if (typeof data !== 'object' || data === null || !('machineId' in data))
    throw new Error('a provider has no machine to read: pick a machine row and press d, or run `notre compute show <id>`')
  return { machineId: ScreenSpecs.decode(MachineRef, data).machineId }
}

const glyphs = { requested: '◌', booting: '◌', enrolling: '◌', ready: '●', unhealthy: '▲', draining: '◐', released: '○', failed: '✗' } satisfies Record<
  Machine['state'],
  string
>

/** Micro-dollars as a person reads them: a rate per hour, or what a machine accrued. */
const money = (micros: number, perHour: boolean): string => (micros === 0 ? 'free' : `$${(micros / 1_000_000).toFixed(2)}${perHour ? '/h' : ''}`)

const minutes = (ms: number) => (ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`)

/** A machine one line: what it is, its provider, and what its state means. */
const machineRows = (machines: ReadonlyArray<Machine>): ReadonlyArray<ScreenRow> =>
  machines.map(entry => ({
    key: entry.id,
    label: `${glyphs[entry.state]} ${entry.id} · ${entry.provider}`,
    detail: [
      entry.state,
      entry.reason ?? (entry.workerId === null ? 'no worker joined' : `worker ${entry.workerId}`),
      money(entry.costMicrosPerHour, true),
    ].join(' · '),
    section: 'machines',
    data: { machineId: entry.id },
  }))

/** A provider one line: whether it can provision, what it costs and what it reads from a spec. */
const providerRows = (providers: ReadonlyArray<ProviderInfo>): ReadonlyArray<ScreenRow> =>
  providers.map(entry => ({
    key: `provider:${entry.provider}`,
    label: `${entry.configured ? '●' : '!'} ${entry.provider} · ${entry.configured ? 'ready' : 'not configured'}`,
    // A provider that cannot provision shows its fix first: the row is where a person learns what to set.
    detail: entry.configured
      ? [money(entry.costMicrosPerHour, true), `honours ${entry.supports.join(', ') || 'nothing'}`].join(' · ')
      : [money(entry.costMicrosPerHour, true), entry.hint ?? `${entry.description} It is not configured yet.`].join(' · '),
    section: 'providers',
    data: { provider: entry.provider },
  }))

/** Every provisioned machine newest first, then the providers an adapter offers: two sections Tab moves between. */
const rows = (output: Schema.Json, also?: Schema.Json): ReadonlyArray<ScreenRow> => [
  ...machineRows(ScreenSpecs.decode(Schema.Array(MachineSchema), output)),
  ...(also === undefined ? [] : providerRows(ScreenSpecs.decode(Schema.Array(ProviderInfoSchema), also))),
]

/** One machine's state, worker, provisioning run, spec, parent, isolation, cost and idle TTL: what `notre compute show` prints, as lines. */
const detailText = (output: Schema.Json): string => {
  const machine = ScreenSpecs.decode(MachineSchema, output)
  const spec = [
    machine.spec.cpu === undefined ? null : `cpu ${machine.spec.cpu}`,
    machine.spec.memoryMb === undefined ? null : `${machine.spec.memoryMb} MiB`,
    machine.spec.region === undefined ? null : `region ${machine.spec.region}`,
    machine.spec.image === undefined ? null : `image ${machine.spec.image}`,
    machine.spec.labels === undefined || machine.spec.labels.length === 0 ? null : `labels ${machine.spec.labels.join(',')}`,
  ].filter(part => part !== null)
  const isolation = machine.isolation
  return [
    `${machine.id} · ${machine.provider} · ${machine.state}`,
    `worker ${machine.workerId ?? 'none'} · run ${machine.runId ?? 'none'}`,
    ...(spec.length === 0 ? [] : [`spec ${spec.join(' · ')}`]),
    // The machine's ancestry and how its adapter really isolated it: a fork of a machine, and a weaker isolation than the
    // spec asked for, are things the state and the provider name cannot tell (`notre compute show` prints the same three).
    ...(machine.forkedFrom === undefined ? [] : [`forked from ${machine.forkedFrom}`]),
    ...(isolation === undefined ? [] : [`isolation ${isolation.kind} (${isolation.via})`]),
    ...(isolation?.warning === null || isolation?.warning === undefined ? [] : [`warning ${isolation.warning}`]),
    `cost ${money(machine.costMicrosPerHour, true)} · ${money(machine.costMicros, false)} so far · idle TTL ${minutes(machine.idleTtlMs)}`,
    ...(machine.reason === null ? [] : [`reason ${machine.reason}`]),
  ].join('\n')
}

/**
 * The machines this installation provisioned and the providers it can provision with (`plans/work/ui-parity.md`, rank 8).
 * Read-only: provisioning and releasing spend money or machine time and stay on `notre compute provision|release`, so the
 * screen offers no key for them. `d` reads one machine.
 */
const computeScreen: ScreenSpec = {
  id: 'compute',
  title: 'Compute',
  slash: 'compute',
  load: { operation: 'compute.list', input: () => ({}) },
  also: { operation: 'compute.providers', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'd',
      label: 'Detail',
      operation: 'compute.get',
      input: machineIdOf,
      confirm: false,
      after: 'result',
      format: detailText,
    },
  ],
}

export default computeScreen
