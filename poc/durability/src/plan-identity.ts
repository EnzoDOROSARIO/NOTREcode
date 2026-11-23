import { type AnyOperation, Kernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { Digest } from 'effect/crypto'

export interface PlanIdentity {
  readonly hash: string
  /** One entry per behavior step, `op|phase|plugin/contribution@pluginVersion`, in plan order. */
  readonly manifest: ReadonlyArray<string>
}

/**
 * Content-addressed stand-in for a generation id, which is process-local. Guards (`admit`) are left
 * out on purpose: they are re-evaluated against the current generation, so changing a guard must not
 * count as drift for a pinned run.
 */
export const planIdentity = (options: { readonly operations: ReadonlyArray<AnyOperation>; readonly extra?: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const digest = yield* Digest.Digest
    const generation = yield* kernel.generation
    const versions = new Map(generation.plugins.map(plugin => [plugin.id, plugin.version]))
    const plans = yield* Effect.forEach(options.operations, operation => kernel.explain(operation))
    const manifest = [
      ...(options.extra ?? []),
      ...plans.flatMap(plan =>
        plan.steps
          .filter(step => step.phase !== 'admit')
          .map(step => `${plan.operationId}|${step.phase}|${step.contribution}@${versions.get(step.plugin) ?? 'unknown'}`),
      ),
    ]
    const hash = (yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(manifest.join('\n')))).slice(0, 16)
    return { hash, manifest } satisfies PlanIdentity
  })

export const diffManifests = (pinned: ReadonlyArray<string>, current: ReadonlyArray<string>) => ({
  missing: pinned.filter(entry => !current.includes(entry)),
  added: current.filter(entry => !pinned.includes(entry)),
})
