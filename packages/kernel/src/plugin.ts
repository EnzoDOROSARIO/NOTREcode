import type { Effect, Scope } from 'effect'
import type { Contribution, EachContribution } from './contribution.ts'
import type { AnyOperation } from './operation.ts'

/**
 * A plugin contributes operation contracts and contributions. `setup` runs in the plugin's own scope,
 * so resources it acquires live exactly as long as the generation that loaded it.
 */
export interface Plugin {
  readonly id: string
  readonly version: string
  readonly operations?: ReadonlyArray<AnyOperation>
  readonly setup: Effect.Effect<ReadonlyArray<Contribution | EachContribution>, unknown, Scope.Scope>
}

export const definePlugin = (plugin: Plugin): Plugin => plugin
