import type { Effect, Schema } from 'effect'
import type { KernelClient } from './client.ts'

/**
 * An operation a page may run for a question an island asked (`IslandEvents.RunAsked`): the plugin that owns the
 * operation declares it, and the page only ever runs what one declared. The name is the plugin's own (`landing.enqueue`),
 * the words an answer gets are the plugin's too (it is the plugin's operation that answered), and `run` is the call
 * itself, written where the contract is at hand.
 */
export interface AskedOperation {
  /** Runs the operation with what the ask carried. The page holds the run, not the control that asked. */
  readonly run: (client: typeof KernelClient.Service, input: Readonly<Record<string, Schema.Json>>) => Effect.Effect<unknown, unknown>
  /** What the page says once it answered. */
  readonly said: string
  /** This installation does not serve the operation at all: what to do about it, since that is the fixable one. */
  readonly refused: string
}

/** What a plugin's `./asked-operations` module exports: every operation of its own a question may run, by id. */
export type AskedOperations = Readonly<Record<string, AskedOperation>>

/**
 * The declaration a question named, from the modules the page loaded
 * (`apps/web/src/web/asked-operations.gen.ts`), or `undefined`: a name no plugin declared runs nothing. The page learns
 * no plugin's name from this, only what each declared operation says.
 */
export const askedOperationOf = (modules: ReadonlyArray<AskedOperations>, operation: string): AskedOperation | undefined => {
  for (const module of modules) {
    // Own names only: `toString` is on every object, and no plugin declared it.
    if (Object.hasOwn(module, operation)) return module[operation]
  }

  return undefined
}
