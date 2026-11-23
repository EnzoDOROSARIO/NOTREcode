import { Effect, Exit, Layer, Scope, Stream, SubscriptionRef } from 'effect'
import { erase } from './erase.ts'
import type { Contribution, EachContribution } from './contribution.ts'
import { GenerationRejected, type InvokeError, ResolutionError } from './errors.ts'
import { authorityRank, CurrentInvocation, type Invocation } from './invocation.ts'
import { type GenerationInfo, Kernel, type KernelShape } from './kernel-service.ts'
import type { AnyOperation, OperationDef, StreamKind, UnaryKind } from './operation.ts'
import { type CompiledPlan, compilePlan, orderContributions, type Registered } from './plan.ts'
import type { Plugin } from './plugin.ts'

interface Generation {
  readonly id: number
  readonly info: GenerationInfo
  readonly scopes: ReadonlyArray<Scope.Closeable>
  readonly operations: ReadonlyMap<string, AnyOperation>
  readonly contributions: ReadonlyMap<string, ReadonlyArray<Registered>>
  /** Plans that do not depend on the invocation (no scoped or matched contributions): resolved once, no lookup key. */
  readonly invariant: Map<string, CompiledPlan | ResolutionError>
  readonly plans: Map<string, CompiledPlan | ResolutionError>
  inflight: number
  pins: number
  retired: boolean
}

const emptyList: ReadonlyArray<Registered> = []

const isInvariant = (items: ReadonlyArray<Registered>): boolean => items.every(item => item.spec.scope === undefined && item.spec.match === undefined)

const validate = (operations: ReadonlyMap<string, AnyOperation>, contributions: ReadonlyMap<string, ReadonlyArray<Registered>>): Array<ResolutionError> => {
  const errors: Array<ResolutionError> = []
  for (const [operationId, items] of contributions) {
    if (!operations.has(operationId)) {
      errors.push(
        new ResolutionError({
          operationId,
          kind: 'UnknownOperation',
          involved: items.map(item => item.id),
          message: `contributions target unknown operation ${operationId}`,
        }),
      )
      continue
    }
    const ids = new Set(items.map(item => item.id))
    for (const item of items) {
      const spec = item.spec
      if (spec.phase === 'impl' && spec.strength === 'force' && authorityRank(spec.scope?.level ?? 'installation') > authorityRank('org')) {
        errors.push(new ResolutionError({ operationId, kind: 'ForceBelowOrg', involved: [item.id], message: `${item.id} uses strength force below org scope` }))
      }
      if (spec.phase === 'prepare' || spec.phase === 'around' || spec.phase === 'finalize') {
        const dangling = [...(spec.before ?? []), ...(spec.after ?? [])].filter(target => !ids.has(target))
        if (dangling.length > 0) {
          errors.push(
            new ResolutionError({
              operationId,
              kind: 'DanglingConstraint',
              involved: [item.id, ...dangling],
              message: `${item.id} orders itself against unknown ${dangling.join(', ')}`,
            }),
          )
        }
      }
    }
    for (const phase of ['prepare', 'around', 'finalize'] as const) {
      const ordered = orderContributions(
        operationId,
        items.filter((item): item is Parameters<typeof orderContributions>[1][number] => item.spec.phase === phase),
      )
      if (ordered instanceof ResolutionError) errors.push(ordered)
    }
    const impls = items.filter(item => item.spec.phase === 'impl')
    for (const [index, left] of impls.entries()) {
      for (const right of impls.slice(index + 1)) {
        if (left.spec.phase !== 'impl' || right.spec.phase !== 'impl') continue
        const sameSlot =
          (left.spec.strength ?? 'normal') === (right.spec.strength ?? 'normal') &&
          left.spec.scope?.level === right.spec.scope?.level &&
          left.spec.scope?.id === right.spec.scope?.id &&
          JSON.stringify(left.spec.match) === JSON.stringify(right.spec.match)
        const ordered = left.spec.overrides?.includes(right.id) || right.spec.overrides?.includes(left.id)
        if (sameSlot && !ordered) {
          errors.push(
            new ResolutionError({
              operationId,
              kind: 'ImplConflict',
              involved: [left.id, right.id].sort(),
              message: `${left.id} and ${right.id} both replace ${operationId} at the same scope and strength; add \`overrides\` or change a scope`,
            }),
          )
        }
      }
    }
  }
  return errors
}

const buildGeneration = (id: number, plugins: ReadonlyArray<Plugin>) =>
  Effect.gen(function* () {
    const diagnostics: Array<string> = []
    const scopes: Array<Scope.Closeable> = []
    const operations = new Map<string, AnyOperation>()
    const contributions = new Map<string, Array<Registered>>()
    const errors: Array<ResolutionError> = []
    const loaded: Array<{ readonly id: string; readonly version: string }> = []
    const crossCutting: Array<{ readonly pluginId: string; readonly each: EachContribution }> = []
    const register = (pluginId: string, operationId: string, spec: Contribution['spec']) => {
      const list = contributions.get(operationId) ?? []
      list.push({ id: `${pluginId}/${spec.name}`, pluginId, spec })
      contributions.set(operationId, list)
    }
    const setups = yield* Effect.forEach(
      plugins,
      plugin =>
        Effect.gen(function* () {
          const scope = yield* Scope.make()
          const exit = yield* Effect.exit(Scope.provide(plugin.setup, scope))
          return { plugin, scope, exit }
        }),
      { concurrency: 'unbounded' },
    )
    for (const { plugin, scope, exit } of setups) {
      if (Exit.isFailure(exit)) {
        diagnostics.push(`plugin ${plugin.id} failed to set up and was excluded: ${String(exit.cause)}`)
        yield* Scope.close(scope, Exit.void)
        continue
      }
      scopes.push(scope)
      loaded.push({ id: plugin.id, version: plugin.version })
      for (const operation of plugin.operations ?? []) {
        const existing = operations.get(operation.id)
        if (existing && existing !== operation) {
          errors.push(
            new ResolutionError({
              operationId: operation.id,
              kind: 'DuplicateOperation',
              involved: [plugin.id],
              message: `${plugin.id} redefines ${operation.id}`,
            }),
          )
        }
        operations.set(operation.id, operation)
      }
      for (const contribution of exit.value) {
        if ('select' in contribution) {
          crossCutting.push({ pluginId: plugin.id, each: contribution })
          continue
        }
        register(plugin.id, contribution.operationId, contribution.spec)
      }
    }
    for (const { pluginId, each } of crossCutting) {
      for (const operation of operations.values()) if (each.select(operation)) register(pluginId, operation.id, each.build(operation))
    }
    errors.push(...validate(operations, contributions))
    for (const operationId of operations.keys()) {
      if (!(contributions.get(operationId) ?? []).some(item => item.spec.phase === 'impl')) diagnostics.push(`operation ${operationId} has no implementation`)
    }
    const generation: Generation = {
      id,
      info: { id, plugins: loaded, diagnostics },
      scopes,
      operations,
      contributions,
      invariant: new Map(),
      plans: new Map(),
      inflight: 0,
      pins: 0,
      retired: false,
    }
    return { generation, errors }
  })

const closeGeneration = (generation: Generation) => Effect.forEach(generation.scopes, scope => Scope.close(scope, Exit.void), { discard: true })

const invocationKey = (invocation: Invocation, key: string | undefined): string => {
  const scope = invocation.scope
  return `${scope.installation ?? ''}|${scope.org ?? ''}|${scope.user ?? ''}|${scope.project ?? ''}|${scope.thread ?? ''}|${invocation.participant.kind}:${invocation.participant.id}|${key ?? ''}`
}

export const makeKernel = (plugins: ReadonlyArray<Plugin>): Effect.Effect<KernelShape, GenerationRejected, Scope.Scope> =>
  Effect.gen(function* () {
    let nextId = 1
    const first = yield* buildGeneration(nextId++, plugins)
    if (first.errors.length > 0) {
      yield* closeGeneration(first.generation)
      return yield* new GenerationRejected({ errors: first.errors })
    }
    let current = first.generation
    const retained = new Map<number, Generation>([[current.id, current]])
    const infoRef = yield* SubscriptionRef.make(current.info)

    const maybeClose = (generation: Generation) =>
      generation.retired && generation.inflight === 0 && generation.pins === 0
        ? Effect.suspend(() => {
            retained.delete(generation.id)
            return closeGeneration(generation)
          })
        : Effect.void

    yield* Effect.addFinalizer(() => Effect.forEach([...retained.values()], closeGeneration, { discard: true }))

    const resolve = (generation: Generation, operation: AnyOperation, invocation: Invocation, input: unknown): CompiledPlan | ResolutionError => {
      const contributions = generation.contributions.get(operation.id) ?? emptyList
      const pinned = generation !== current
      const guards = pinned ? (current.contributions.get(operation.id) ?? emptyList).filter(item => item.spec.phase === 'admit') : undefined
      const key = operation.matchKey ? operation.matchKey(input) : undefined
      const invariant = isInvariant(contributions) && (guards === undefined || isInvariant(guards))
      const cache = invariant ? generation.invariant : generation.plans
      const cacheKey = `${operation.id}#${pinned ? current.id : ''}#${invariant ? '' : invocationKey(invocation, key)}`
      const cached = cache.get(cacheKey)
      if (cached) return cached
      const compiled = compilePlan({ operation, generation: generation.id, contributions, invocation, key, ...(guards ? { guards } : {}) })
      cache.set(cacheKey, compiled)
      return compiled
    }

    const unknownOperation = (operation: AnyOperation) =>
      new ResolutionError({
        operationId: operation.id,
        kind: 'UnknownOperation',
        involved: [],
        message: `${operation.id} is not registered in this generation`,
      })

    const generationFor = (pin: number | undefined) => (pin === undefined ? current : (retained.get(pin) ?? current))

    const track = (generation: Generation) =>
      Effect.sync(() => {
        generation.inflight++
      })
    const untrack = (generation: Generation) =>
      Effect.suspend(() => {
        generation.inflight--
        return maybeClose(generation)
      })

    const kernel: KernelShape = {
      invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I, options?: { readonly pin?: number }): Effect.Effect<O, E | InvokeError> => {
        const execute = (generation: Generation, plan: CompiledPlan | ResolutionError): Effect.Effect<O, E | InvokeError> => {
          if (plan instanceof ResolutionError) return Effect.fail(plan)
          const run: Effect.Effect<O, E | InvokeError, Kernel> = erase(plan.run(input))
          return Effect.suspend(() => {
            generation.inflight++
            return run.pipe(Effect.provideService(Kernel, kernel), Effect.ensuring(untrack(generation)))
          })
        }
        if (options?.pin === undefined) {
          const plan = current.invariant.get(`${operation.id}##`)
          if (plan) return execute(current, plan)
        }
        return Effect.flatMap(Effect.service(CurrentInvocation), invocation => {
          const generation = generationFor(options?.pin)
          if (!generation.operations.has(operation.id)) return Effect.fail(unknownOperation(operation))
          return execute(generation, resolve(generation, operation, invocation, input))
        })
      },

      stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: I, options?: { readonly pin?: number }) => {
        const once = (generation: Generation): Stream.Stream<O, E | InvokeError> =>
          Stream.unwrap(
            Effect.flatMap(Effect.service(CurrentInvocation), invocation => {
              if (!generation.operations.has(operation.id)) return Effect.fail(unknownOperation(operation))
              const plan = resolve(generation, operation, invocation, input)
              if (plan instanceof ResolutionError) return Effect.fail(plan)
              const stream: Stream.Stream<O, E | InvokeError, Kernel> = erase(plan.run(input))
              return Effect.as(track(generation), stream.pipe(Stream.provideService(Kernel, kernel), Stream.ensuring(untrack(generation))))
            }),
          )
        if (options?.pin !== undefined || operation.onGenerationChange !== 'restart') return once(generationFor(options?.pin))
        return SubscriptionRef.changes(infoRef).pipe(Stream.switchMap(() => once(current)))
      },

      explain: (operation, invocation) =>
        Effect.flatMap(Effect.service(CurrentInvocation), ambient => {
          const plan = resolve(current, operation, invocation ?? ambient, undefined)
          return plan instanceof ResolutionError ? Effect.fail(plan) : Effect.succeed(plan.explanation)
        }),

      operations: Effect.sync(() => [...current.operations.values()]),
      generation: Effect.sync(() => current.info),
      generations: SubscriptionRef.changes(infoRef),

      reload: nextPlugins =>
        Effect.gen(function* () {
          const built = yield* buildGeneration(nextId++, nextPlugins)
          if (built.errors.length > 0) {
            yield* closeGeneration(built.generation)
            return yield* new GenerationRejected({ errors: built.errors })
          }
          // oxlint-disable-next-line antislop/no-passthrough-variable -- snapshot: `current` is reassigned below
          const previous = current
          current = built.generation
          retained.set(current.id, current)
          previous.retired = true
          yield* SubscriptionRef.set(infoRef, current.info)
          yield* maybeClose(previous)
          return current.info
        }),

      pin: Effect.sync(() => {
        // oxlint-disable-next-line antislop/no-passthrough-variable -- snapshot: release must target this generation even after a reload
        const generation = current
        generation.pins++
        return {
          generation: generation.id,
          release: Effect.suspend(() => {
            generation.pins--
            return maybeClose(generation)
          }),
        }
      }),
    }
    return kernel
  })

export const layer = (plugins: ReadonlyArray<Plugin>): Layer.Layer<Kernel, GenerationRejected> => Layer.effect(Kernel, makeKernel(plugins))

export type { Contribution }
