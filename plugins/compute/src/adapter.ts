import { type Contribution, contribute, contributeEach, type EachContribution } from '@maocode/kernel'
import { Effect, type Redacted } from 'effect'
import {
  type ComputeFailure,
  ComputeNotConfigured,
  type ComputeSpec,
  computeAdapterCreate,
  computeAdapterDestroy,
  computeAdapterStart,
  computeProviders,
  type ProviderInfo,
} from './contracts.ts'

type AdapterError = ComputeNotConfigured | ComputeFailure

/** What one provider does. Each step runs inside the durable provisioning run, so it must be safe to repeat. */
export interface ComputeAdapter {
  readonly info: ProviderInfo
  /** Creates the machine (idempotent on `machineId`) and answers a handle `start` and `destroy` get back. */
  readonly create: (input: { readonly machineId: string; readonly spec: ComputeSpec }) => Effect.Effect<string, AdapterError>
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
  /** Stops the worker and removes the machine. Must succeed when it is already gone. */
  readonly destroy: (input: { readonly machineId: string; readonly handle: string | null }) => Effect.Effect<void, AdapterError>
}

/** An adapter that is loaded but cannot provision: every step fails with the hint `info` carries. */
export const notConfigured = (info: ProviderInfo): ComputeAdapter => {
  const refuse = () =>
    Effect.fail(
      new ComputeNotConfigured({
        provider: info.provider,
        message: `${info.provider} is not configured`,
        hint: info.hint ?? `Configure the ${info.provider} adapter (mao config edit), then retry.`,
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
  const contributions: ReadonlyArray<Contribution> = [
    contribute(computeProviders).finalize({ name: `provider-${provider}`, map: providers => Effect.succeed([...providers, adapter.info]) }),
    contribute(computeAdapterCreate).impl({
      name: provider,
      match: { keys: [provider] },
      run: input => Effect.map(adapter.create({ machineId: input.machineId, spec: input.spec }), handle => ({ handle })),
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
  ]
  return contributions.map(contribution => contributeEach({ select: operation => operation.id === contribution.operationId, build: () => contribution.spec }))
}
