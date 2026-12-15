import { type Contribution, contribute, type EachContribution } from '@notrecode/kernel/contribution'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect, type Redacted } from 'effect'
import {
  type ComputeFailure,
  ComputeNotConfigured,
  type ComputeSpec,
  type Created,
  computeAdapterCreate,
  computeAdapterDestroy,
  computeAdapterFork,
  computeAdapterForkBatch,
  computeAdapterProbe,
  computeAdapterStart,
  computeProviders,
  type ProviderInfo,
} from './contracts.ts'

type AdapterError = ComputeNotConfigured | ComputeFailure

/** What one provider does. Each step runs inside the durable provisioning run, so it must be safe to repeat. */
export interface ComputeAdapter {
  readonly info: ProviderInfo
  /**
   * Creates the machine (idempotent on `machineId`) and answers a handle `start` and `destroy` get back, or the handle
   * with the isolation it chose (`compute.get` shows it).
   */
  readonly create: (input: { readonly machineId: string; readonly spec: ComputeSpec }) => Effect.Effect<string | Created, AdapterError>
  /**
   * Starts (or restarts) the fleet worker with `--id <machineId>`. The token is one-time and bound to the machine id;
   * hand it to the worker through its environment or stdin, never argv or a log line.
   */
  readonly start: (input: {
    readonly machineId: string
    readonly handle: string
    readonly spec: ComputeSpec
    readonly coordinatorUrl: string
    readonly token: Redacted.Redacted<string>
  }) => Effect.Effect<void, AdapterError>
  /**
   * Optional capability `fork`: creates `machineId` as a copy of the running machine `from` (idempotent), stopping the
   * worker the copy inherited; `start` then enrolls it. Answers like `create`.
   */
  readonly fork?: (input: {
    readonly machineId: string
    readonly from: { readonly machineId: string; readonly handle: string }
    readonly spec: ComputeSpec
  }) => Effect.Effect<string | Created, AdapterError>
  /** Optional capability `fork-batch`: creates every copy of one fork at once; each `fork` call then finds its machine. */
  readonly forkBatch?: (input: {
    readonly from: { readonly machineId: string; readonly handle: string }
    readonly machineIds: ReadonlyArray<string>
    readonly spec: ComputeSpec
  }) => Effect.Effect<void, AdapterError>
  /** Stops the worker and removes the machine. Must succeed when it is already gone. */
  readonly destroy: (input: { readonly machineId: string; readonly handle: string | null }) => Effect.Effect<void, AdapterError>
  /**
   * Optional capability `probe`: answers whether the running machine still responds (a ping or exec on it). A probe
   * that fails or times out counts as a miss; a provider without it is never marked unhealthy.
   */
  readonly probe?: (input: { readonly machineId: string; readonly handle: string }) => Effect.Effect<void, AdapterError>
}

const toCreated = (created: string | Created): Created => (typeof created === 'string' ? { handle: created } : created)

/** An adapter that is loaded but cannot provision: every step fails with the hint `info` carries. */
export const notConfigured = (info: ProviderInfo): ComputeAdapter => {
  const refuse = () =>
    Effect.fail(
      new ComputeNotConfigured({
        provider: info.provider,
        message: `${info.provider} is not configured`,
        hint: info.hint ?? `Configure the ${info.provider} adapter (notre config edit), then retry.`,
      }),
    )
  return { info, create: refuse, start: refuse, destroy: () => Effect.void }
}

/**
 * The contributions that register a provider: its row in `compute.providers` and the `compute.adapter.*` impls matched
 * on its name. They apply only while the compute plugin is loaded, so an adapter plugin boots on its own.
 */
export const registerAdapter = (adapter: ComputeAdapter): ReadonlyArray<EachContribution> => {
  const provider = adapter.info.provider
  const fork = adapter.fork
  const forkBatch = adapter.forkBatch
  const probe = adapter.probe
  const capabilities = [
    ...(fork === undefined ? [] : ['fork' as const]),
    ...(forkBatch === undefined ? [] : ['fork-batch' as const]),
    ...(probe === undefined ? [] : ['probe' as const]),
  ]
  const contributions: ReadonlyArray<Contribution> = [
    contribute(computeProviders).finalize({
      name: `provider-${provider}`,
      map: providers => Effect.succeed([...providers, capabilities.length === 0 ? adapter.info : { ...adapter.info, capabilities }]),
    }),
    contribute(computeAdapterCreate).impl({
      name: provider,
      match: { keys: [provider] },
      run: input => Effect.map(adapter.create({ machineId: input.machineId, spec: input.spec }), toCreated),
    }),
    contribute(computeAdapterStart).impl({
      name: provider,
      match: { keys: [provider] },
      run: input =>
        Effect.as(
          adapter.start({ machineId: input.machineId, handle: input.handle, spec: input.spec, coordinatorUrl: input.coordinatorUrl, token: input.token }),
          {},
        ),
    }),
    contribute(computeAdapterDestroy).impl({
      name: provider,
      match: { keys: [provider] },
      run: input => Effect.as(adapter.destroy({ machineId: input.machineId, handle: input.handle }), {}),
    }),
    ...(probe === undefined
      ? []
      : [
          contribute(computeAdapterProbe).impl({
            name: provider,
            match: { keys: [provider] },
            run: input => Effect.as(probe({ machineId: input.machineId, handle: input.handle }), {}),
          }),
        ]),
    ...(fork === undefined
      ? []
      : [
          contribute(computeAdapterFork).impl({
            name: provider,
            match: { keys: [provider] },
            run: input => Effect.map(fork({ machineId: input.machineId, from: input.from, spec: input.spec }), toCreated),
          }),
        ]),
    ...(forkBatch === undefined
      ? []
      : [
          contribute(computeAdapterForkBatch).impl({
            name: provider,
            match: { keys: [provider] },
            run: input => Effect.as(forkBatch({ from: input.from, machineIds: input.machineIds, spec: input.spec }), {}),
          }),
        ]),
  ]
  return contributions.map(whenLoaded)
}
