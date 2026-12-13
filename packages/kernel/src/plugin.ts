import { Effect, Layer, type Scope } from 'effect'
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

/**
 * The plugin with services its setup needs that the runtime does not own (the tools' `Workspace`, a fetch client). The
 * layer builds in the plugin's generation scope, so what it acquires closes with the generation.
 */
export const provideSetup = <R, A, RIn = never>(plugin: Plugin<R>, services: Layer.Layer<A, never, RIn>): Plugin<Exclude<R, A> | RIn> => ({
  id: plugin.id,
  version: plugin.version,
  operations: plugin.operations ?? [],
  setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
})
