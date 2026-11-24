import { Effect, Schema } from 'effect'

/** An implementation broke the adapter contract outright: the case fails with what it saw. */
export class ContractBreach extends Schema.TaggedError<ContractBreach>()('ContractBreach', { message: Schema.String, hint: Schema.String }) {}

/** Fails the case with `message` unless `condition` holds. */
export const expect = (condition: boolean, message: string): Effect.Effect<void, ContractBreach> =>
  condition
    ? Effect.void
    : Effect.fail(
        new ContractBreach({
          message,
          hint: 'Make the implementation honour the contract its interface documents; the other implementations show the expected value.',
        }),
      )
