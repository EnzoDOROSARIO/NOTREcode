import { Schema } from 'effect'
import { OnDemandPolicy } from './contracts.ts'

const Millis = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))

/**
 * `plugins.builtin.compute.config`: on-demand workers for the fleet coordinator. Each provider is its own built-in
 * (`compute-local`, `compute-ssh`, …) that requires this one. Spends money or machine time, so on-demand provisioning
 * from `fleet.run` is a separate switch.
 */
export const ComputeSettings = Schema.Struct({
  /** A ready machine with no work for this long is released. Default 15 minutes; a spec's `idleTtlMs` wins. */
  idleTtlMs: Schema.optionalKey(Millis(1_000, 7 * 24 * 3_600_000)),
  /** How often idle machines are looked for. Default 30 s. */
  idleCheckMs: Schema.optionalKey(Millis(100, 3_600_000)),
  /** How long a started worker has to join the coordinator; also the enrollment token's lifetime. Default 2 minutes. */
  enrollTimeoutMs: Schema.optionalKey(Millis(1_000, 3_600_000)),
  /** How long a release waits for the worker's outstanding work before it destroys the machine. Default 30 s. */
  drainTimeoutMs: Schema.optionalKey(Millis(0, 3_600_000)),
  /** `fleet.run --labels` provisioning. Default off. */
  onDemand: Schema.optionalKey(OnDemandPolicy),
})
export type ComputeSettings = typeof ComputeSettings.Type
