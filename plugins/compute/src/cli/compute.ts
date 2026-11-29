import { type CliFailure, defineCliCommand, failure, Output, render, Server, type ServerTarget } from '@maocode/cli-plugin'
import { renderOutput, TableLayout } from '@maocode/runtime-contracts/render'
import { Effect, Schema, Terminal } from 'effect'
import { type ComputeSpec, computeGet, computeList, computeProviders, computeProvision, computeRelease, type MachineState } from '../contracts.ts'
import { computeRender } from '../exposures.ts'

/**
 * What a read says when nothing on this installation hosts a coordinator: the subject an empty result would print, and
 * one command to change that. The adapter switches it does not name are in `mao help compute`, so the hint stays inside
 * the 80 cells a terminal has.
 */
const disabled = () => failure('no compute on this installation', '`mao config set fleet.enabled true` — then `mao serve` hosts the coordinator.')

/**
 * A disabled plugin explains how to enable it instead of answering "unknown operation": compute rides on the fleet
 * coordinator the running server hosts, so the server that has it off decides. A missing address or token raises its own
 * failure first, and that one names `mao serve` too.
 */
const onCompute = <A>(call: Effect.Effect<A, CliFailure>): Effect.Effect<A, CliFailure> =>
  call.pipe(
    Effect.catchIf(
      error => error.code === 'not_found',
      () => disabled(),
    ),
  )
/** `mao serve` address when it is not `server.host:server.port` (after `mao serve --port 0`). */
const urlFlag = Schema.optionalKey(
  Schema.String.annotate({
    description: '`mao serve` address when it is not server.host:server.port (for example after `mao serve --port 0`).',
  }),
)

const targetOf = (flags: { readonly url?: string | undefined }): ServerTarget => (flags.url === undefined ? {} : { url: flags.url })

/** The terminal's cells, or the 80 a pipe and a CI log are readable at: a table is laid out where it is printed. */
const terminalWidth = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  const columns = yield* terminal.columns
  return columns > 0 ? columns : 80
})

/**
 * Prints an output with the operation's exposure rendering, the same text the TUI and the web palette show. A table is
 * laid out here, at this terminal's width: `renderOutput` gives the cells, the width decides how much of a prose cell
 * fits, and an id or a command is never the cell that paid for the room.
 */
const printed = <O, I>(operation: string, output: O, input: I) =>
  Effect.gen(function* () {
    const out = yield* Output
    const spec = computeRender(operation)
    const rendered = spec === undefined ? undefined : renderOutput({ spec, output, input })
    if (rendered === undefined) return yield* render(output, out.line(JSON.stringify(output, null, 2)))
    const lines =
      rendered.table === undefined ? rendered.lines : TableLayout.lines({ table: rendered.table, after: rendered.after, width: yield* terminalWidth })
    yield* render(
      output,
      Effect.forEach(lines, line => (line.status ? out.status(line.text) : out.line(line.text)), { discard: true }),
    )
  })

const providers = (options: { readonly target: ServerTarget }) =>
  Effect.gen(function* () {
    const server = yield* Server
    return yield* printed(computeProviders.id, yield* onCompute(server.invoke(computeProviders, {}, options.target)), {})
  })

const provision = (options: { readonly target: ServerTarget; readonly provider: string; readonly machineId: string | undefined; readonly spec: ComputeSpec }) =>
  Effect.gen(function* () {
    const server = yield* Server
    const asked = { provider: options.provider, spec: options.spec }
    const input = options.machineId === undefined ? asked : { ...asked, machineId: options.machineId }
    return yield* printed(computeProvision.id, yield* onCompute(server.invoke(computeProvision, input, options.target)), input)
  })

const list = (options: { readonly target: ServerTarget; readonly states: ReadonlyArray<MachineState> | undefined }) =>
  Effect.gen(function* () {
    const server = yield* Server
    const input = options.states === undefined ? {} : { states: options.states }
    return yield* printed(computeList.id, yield* onCompute(server.invoke(computeList, input, options.target)), input)
  })

const show = (options: { readonly target: ServerTarget; readonly machineId: string }) =>
  Effect.gen(function* () {
    const server = yield* Server
    const input = { machineId: options.machineId }
    return yield* printed(computeGet.id, yield* onCompute(server.invoke(computeGet, input, options.target)), input)
  })

const release = (options: { readonly target: ServerTarget; readonly machineId: string; readonly confirm: boolean }) =>
  options.confirm
    ? Effect.gen(function* () {
        const server = yield* Server
        const input = { machineId: options.machineId, confirm: true } as const
        return yield* printed(computeRelease.id, yield* onCompute(server.invoke(computeRelease, input, options.target)), input)
      })
    : Effect.fail(
        failure(
          `releasing ${options.machineId} destroys the machine and its worker directory`,
          `Run \`mao compute release ${options.machineId} --confirm\`; its record and cost stay in \`mao compute list\`.`,
        ),
      )

const toggle = (description: string) => Schema.optionalKey(Schema.Boolean.annotate({ description }))
const machineId = Schema.String.annotate({ description: 'Machine id (`mao compute list`).' })

/** Comma lists are what the flag has always taken: `--labels gpu,region=eu` is two entries. */
const commaList = (text: string) =>
  text
    .split(',')
    .map(each => each.trim())
    .filter(each => each !== '')

/** A spec the flags fill in one field at a time: the contract's shape, with its optional keys writable. */
type WritableSpec = { -readonly [Key in keyof ComputeSpec]: ComputeSpec[Key] }

/** Each flag adds its spec field only when it was given: an omitted value is not the same as a default one. */
const specOf = (flags: {
  readonly cpu?: number | undefined
  readonly memoryMb?: number | undefined
  readonly image?: string | undefined
  readonly region?: string | undefined
  readonly idleTtlMs?: number | undefined
  readonly labels?: string | undefined
}): ComputeSpec => {
  const spec: WritableSpec = {}
  if (flags.cpu !== undefined) spec.cpu = flags.cpu
  if (flags.memoryMb !== undefined) spec.memoryMb = flags.memoryMb
  if (flags.image !== undefined) spec.image = flags.image
  if (flags.region !== undefined) spec.region = flags.region
  if (flags.idleTtlMs !== undefined) spec.idleTtlMs = flags.idleTtlMs
  if (flags.labels !== undefined) spec.labels = commaList(flags.labels)
  return spec
}

export const computeProvidersCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({ url: urlFlag }),
  run: ({ flags }) => providers({ target: targetOf(flags) }),
})

export const computeProvisionCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    url: urlFlag,
    provider: Schema.String.annotate({ description: 'A provider from `mao compute providers` (local, ssh, docker, …).' }),
    id: Schema.optionalKey(Schema.String.annotate({ description: 'Machine id and idempotency key (default: generated).' })),
    cpu: Schema.optionalKey(Schema.Int.annotate({ description: 'vCPUs (the local adapter: worker slots).' })),
    memoryMb: Schema.optionalKey(Schema.Int.annotate({ description: 'Memory in MiB.' })),
    image: Schema.optionalKey(Schema.String.annotate({ description: 'Image or template the machine boots.' })),
    region: Schema.optionalKey(Schema.String.annotate({ description: 'Region or host group.' })),
    idleTtlMs: Schema.optionalKey(Schema.Int.annotate({ description: 'Released after this long without work.' })),
    labels: Schema.optionalKey(Schema.String.annotate({ description: 'Comma-separated worker labels (`gpu,region=eu`).' })),
  }),
  run: ({ flags }) =>
    provision({
      target: targetOf(flags),
      provider: flags.provider,
      machineId: flags.id,
      spec: specOf(flags),
    }),
})

export const computeListCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    url: urlFlag,
    state: Schema.optionalKey(
      Schema.Literals(['requested', 'booting', 'enrolling', 'ready', 'draining', 'released', 'failed']).annotate({
        description: 'Only machines in this state.',
      }),
    ),
  }),
  run: ({ flags }) => list({ target: targetOf(flags), states: flags.state === undefined ? undefined : [flags.state] }),
})

export const computeShowCommand = defineCliCommand({
  args: Schema.Struct({ id: machineId }),
  flags: Schema.Struct({ url: urlFlag }),
  run: ({ args, flags }) => show({ target: targetOf(flags), machineId: args.id }),
})

export const computeReleaseCommand = defineCliCommand({
  args: Schema.Struct({ id: machineId }),
  flags: Schema.Struct({
    url: urlFlag,
    confirm: toggle('Required: the machine and its worker directory are destroyed.'),
  }),
  run: ({ args, flags }) => release({ target: targetOf(flags), machineId: args.id, confirm: flags.confirm === true }),
})
