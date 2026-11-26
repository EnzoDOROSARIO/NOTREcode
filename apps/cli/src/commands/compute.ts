import { type ComputeSpec, computeGet, computeList, computeProviders, computeProvision, computeRelease, type MachineState } from '@maocode/compute/contracts'
import { computeRender } from '@maocode/compute/exposures'
import { renderOutput } from '@maocode/mcp/render'
import type { RuntimeShape } from '@maocode/runtime'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { invokeServer, serverTarget } from '../remote.ts'
import { type CliEnvironment, withCoreRuntime } from '../runtime.ts'

/** Compute rides on the fleet coordinator `mao serve` hosts: both must be on in this installation. */
const requireCompute = (runtime: RuntimeShape) =>
  runtime.config.fleet.enabled && runtime.config.fleet.compute?.enabled === true
    ? Effect.void
    : Effect.fail(
        cliErrors.failure(
          'compute is not enabled in this installation',
          'Run `mao config set fleet.enabled true`, turn on the on-demand workers with `mao config edit` (fleet.compute.enabled; adapters: compute.local/ssh/docker), then restart `mao serve` and retry.',
        ),
      )

/** Prints an output with the operation's exposure rendering, the same text the TUI and the web palette show. */
const printed = (operation: string, output: unknown, input: unknown) =>
  Effect.gen(function* () {
    const out = yield* Output
    const spec = computeRender(operation)
    const rendered = spec === undefined ? undefined : renderOutput({ spec, output, input })
    yield* render(
      output,
      rendered === undefined
        ? out.line(JSON.stringify(output, null, 2))
        : Effect.forEach(rendered.lines, line => (line.status ? out.status(line.text) : out.line(line.text)), { discard: true }),
    )
  })

interface ServerOptions {
  /** `mao serve` address when it is not the one config names. */
  readonly url: string | undefined
}

type Target = Effect.Success<ReturnType<typeof serverTarget>>

const onServer = <A, E>(options: ServerOptions, use: (target: Target) => Effect.Effect<A, E, CliEnvironment>) =>
  withCoreRuntime(
    ({ runtime }) =>
      Effect.gen(function* () {
        yield* requireCompute(runtime)
        return yield* use(yield* serverTarget({ url: options.url }))
      }),
    { pluginLoad: 'off' },
  )

const providers = (options: ServerOptions) =>
  onServer(options, target => Effect.flatMap(invokeServer(target, computeProviders, {}), output => printed(computeProviders.id, output, {})))

const provision = (options: ServerOptions & { readonly provider: string; readonly machineId: string | undefined; readonly spec: ComputeSpec }) =>
  onServer(options, target => {
    const input = { provider: options.provider, spec: options.spec, ...(options.machineId === undefined ? {} : { machineId: options.machineId }) }
    return Effect.flatMap(invokeServer(target, computeProvision, input), output => printed(computeProvision.id, output, input))
  })

const list = (options: ServerOptions & { readonly states: ReadonlyArray<MachineState> | undefined }) =>
  onServer(options, target => {
    const input = options.states === undefined ? {} : { states: options.states }
    return Effect.flatMap(invokeServer(target, computeList, input), output => printed(computeList.id, output, input))
  })

const show = (options: ServerOptions & { readonly machineId: string }) =>
  onServer(options, target =>
    Effect.flatMap(invokeServer(target, computeGet, { machineId: options.machineId }), output => printed(computeGet.id, output, options)),
  )

const release = (options: ServerOptions & { readonly machineId: string; readonly confirm: boolean }) =>
  options.confirm
    ? onServer(options, target =>
        Effect.flatMap(invokeServer(target, computeRelease, { machineId: options.machineId, confirm: true }), output =>
          printed(computeRelease.id, output, options),
        ),
      )
    : Effect.fail(
        cliErrors.failure(
          `releasing ${options.machineId} destroys the machine and its worker directory`,
          `Run \`mao compute release ${options.machineId} --confirm\`; its record and cost stay in \`mao compute list\`.`,
        ),
      )

/** The compute commands, grouped so the module has one export. */
export const compute = { providers, provision, list, show, release }
