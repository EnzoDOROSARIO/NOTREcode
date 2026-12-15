import { CurrentInvocation, type Invocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import type { Connection } from '@notrecode/sdk/client'
import { Effect, Stream } from 'effect'

/**
 * A `Connection` over a kernel this process already booted (the `notre` CLI's), so `notre tui` reuses the CLI's runtime
 * and composition instead of booting a second one. Every call runs under `invocation()` (a fresh correlation id each).
 */
export const kernelConnection = (options: {
  readonly kernel: KernelShape
  readonly participant: Participant
  readonly invocation: () => Invocation
  readonly close?: Effect.Effect<void>
}): Connection => ({
  channel: 'local',
  participant: Effect.succeed(options.participant),
  invoke: (operation, input) => Effect.suspend(() => options.kernel.invoke(operation, input).pipe(withInvocation(options.invocation()))),
  stream: (operation, input) =>
    Stream.suspend(() => options.kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, options.invocation()))),
  invokeEncoded: (operationId, input) => Effect.suspend(() => options.kernel.invokeEncoded(operationId, input).pipe(withInvocation(options.invocation()))),
  streamEncoded: (operationId, input) =>
    Stream.suspend(() => options.kernel.streamEncoded(operationId, input).pipe(Stream.provideService(CurrentInvocation, options.invocation()))),
  generations: options.kernel.generations,
  close: options.close ?? Effect.void,
})
