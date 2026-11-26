import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { Effect } from 'effect'
import {
  type KindReport,
  type KindState,
  type Leftover,
  leftoverFailure,
  type Outcome,
  leftoverKinds,
  leftoversList,
  leftoversReap,
  leftoversRemove,
  leftoversScan,
} from './contracts.ts'

export interface LeftoversOptions {
  /** The kinds to fan out over. Default: every kind this installation can list. */
  readonly kinds?: ReadonlyArray<string>
  /** Grace period: a leftover younger than this many days is left alone. Default 7. */
  readonly olderThanDays?: number
}

/** One kind's scan result: its report plus what it listed. */
type KindBucket = KindReport & { readonly items: ReadonlyArray<Leftover> }

const defaultOlderThanDays = 7

/** The kind of an id: everything before its first `:`, which is the key `leftovers.scan` dispatches on. */
const kindOf = (id: string): string => id.slice(0, id.indexOf(':'))

/**
 * Leftover state as one preview and one removal: `leftovers.list` fans out over the configured kinds, and
 * `leftovers.remove` groups ids by kind and reaps each kind through the owner's own operations, so nothing here signals a
 * pid or deletes a folder itself. Each owner (processes, workspace-jj, runs, artifacts) contributes an impl of the two
 * halves matched on its kind key; a kind with no owner is reported `unavailable` and hides no other kind.
 *
 * This package depends on `@maocode/kernel` and `effect` only: the exposure (`exposeTools`) and the Settings section
 * (`contributeUi`/`serveUiFolder`) live in the runtime built-in (`packages/runtime/src/leftovers-builtin.ts`), because
 * `@maocode/mcp` and `@maocode/docklayout` reach `@maocode/inbox` → `@maocode/runs`, which depends on this package.
 */
export const leftoversPlugin = (options: LeftoversOptions = {}) =>
  definePlugin({
    id: 'leftovers',
    version: '0.1.0',
    operations: [leftoversScan, leftoversReap, leftoversList, leftoversRemove],
    // Building the fan-out reads no service: both contributions resolve the kernel when they run.
    setup: Effect.sync(() => {
      const configured = [...new Set(options.kinds ?? leftoverKinds)]
      const threshold = options.olderThanDays ?? defaultOlderThanDays

      const criteriaOf = (input: { readonly olderThanDays?: number | undefined; readonly project?: string | undefined }) => ({
        olderThanDays: input.olderThanDays ?? threshold,
        project: input.project ?? null,
      })

      /** One kind's scan: a missing owner or a failed scan is a report, never a failed preview. */
      const readKind = (kind: string, criteria: { readonly olderThanDays: number; readonly project: string | null }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          return yield* kernel.invoke(leftoversScan, { kind, ...criteria }).pipe(
            Effect.map((items): KindBucket => ({ kind, state: 'ok', count: items.length, message: null, items })),
            Effect.catchTag('ResolutionError', (error): Effect.Effect<KindBucket> =>
              Effect.succeed({
                kind,
                state: (error.kind === 'MissingImpl' ? 'unavailable' : 'failed') satisfies KindState,
                count: 0,
                message: error.kind === 'MissingImpl' ? `Enable the plugin that owns ${kind} leftovers, or drop it from leftovers.kinds.` : error.message,
                items: [],
              }),
            ),
            Effect.catch((error): Effect.Effect<KindBucket> =>
              Effect.succeed({
                kind,
                state: 'failed' satisfies KindState,
                count: 0,
                message: `Reading ${kind} leftovers failed: ${leftoverFailure(error).message}`,
                items: [],
              }),
            ),
          )
        })

      const list = (input: typeof leftoversList.input.Type) =>
        Effect.gen(function* () {
          const requested = [...new Set(input.kinds ?? configured)]
          const criteria = criteriaOf(input)
          const buckets = yield* Effect.forEach(requested, kind => readKind(kind, criteria), { concurrency: 4 })
          return {
            items: buckets.flatMap(bucket => bucket.items),
            kinds: buckets.map(({ kind, state, count, message }) => ({ kind, state, count, message })),
          }
        }).pipe(Effect.withSpan('leftovers list', { attributes: { kinds: (input.kinds ?? configured).length } }))

      /** Reaps one kind's ids through its owner; every id the owner refuses still gets an outcome. */
      const reapKind = (kind: string, ids: ReadonlyArray<string>, criteria: { readonly olderThanDays: number; readonly project: string | null }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          return yield* kernel.invoke(leftoversReap, { kind, ids, ...criteria }).pipe(
            Effect.catchTag('ResolutionError', (error): Effect.Effect<ReadonlyArray<Outcome>> =>
              Effect.succeed(
                ids.map((id): Outcome => ({
                  id,
                  removed: false,
                  message: error.kind === 'MissingImpl' ? `Enable the plugin that owns ${kind} leftovers, or drop it from leftovers.kinds.` : error.message,
                })),
              ),
            ),
            Effect.catch((error): Effect.Effect<ReadonlyArray<Outcome>> =>
              Effect.succeed(
                ids.map((id): Outcome => ({ id, removed: false, message: `Removing ${kind} leftovers failed: ${leftoverFailure(error).message}` })),
              ),
            ),
          )
        })

      const remove = (input: typeof leftoversRemove.input.Type) =>
        Effect.gen(function* () {
          const criteria = criteriaOf(input)
          const groups = new Map<string, Array<string>>()
          for (const id of input.ids) {
            const kind = kindOf(id)
            const ids = groups.get(kind) ?? []
            ids.push(id)
            groups.set(kind, ids)
          }
          const answered = new Map<string, Outcome>()
          yield* Effect.forEach(
            groups,
            ([kind, ids]) =>
              Effect.gen(function* () {
                if (!configured.includes(kind)) {
                  for (const id of ids)
                    answered.set(id, {
                      id,
                      removed: false,
                      message: `Unknown leftover kind ${kind}: leftovers.list names the kinds this installation lists.`,
                    })
                  return
                }
                const outcomes = yield* reapKind(kind, ids, criteria)
                for (const outcome of outcomes) answered.set(outcome.id, outcome)
              }),
            { concurrency: 4, discard: true },
          ).pipe(Effect.withSpan('leftovers remove', { attributes: { kinds: groups.size, count: input.ids.length } }))
          return {
            outcomes: input.ids.map((id): Outcome => answered.get(id) ?? { id, removed: false, message: 'Not a current leftover: run leftovers.list again.' }),
          }
        })

      return [
        contribute(leftoversList).impl({ name: 'fan-out', strength: 'default', run: list }),
        contribute(leftoversRemove).impl({ name: 'fan-out', strength: 'default', run: remove }),
      ]
    }),
  })
