import type { Effect, Scope } from 'effect'
import type { Contribution, EachContribution } from './contribution.ts'
import { erase } from './erase.ts'
import type { AnyOperation } from './operation.ts'

/**
 * A plugin contributes operation contracts and contributions. `setup` runs in the plugin's own scope, so resources
 * it acquires live exactly as long as the generation that loaded it. `R` names the services setup needs (a
 * FileSystem, a SQL client, …); the entry point provides them once when it creates the kernel, and every later
 * generation gets the same services. Contributions capture what they need from setup.
 */
export interface Plugin<R = never> {
  readonly id: string
  /**
   * Part of the plan identity durable runs pin. A loader that reloads changed code must change it (for example by
   * appending a content hash), or a pin would resume on different code under the same identity.
   */
  readonly version: string
  readonly operations?: ReadonlyArray<AnyOperation>
  readonly setup: Effect.Effect<ReadonlyArray<Contribution | EachContribution>, unknown, Scope.Scope | R>
}

/** Infers the services setup needs; `Scope` is provided by the kernel, so it is not one of them. */
export const definePlugin = <R = never>(
  plugin: Omit<Plugin, 'setup'> & { readonly setup: Effect.Effect<ReadonlyArray<Contribution | EachContribution>, unknown, R> },
): Plugin<Exclude<R, Scope.Scope>> => erase(plugin)
