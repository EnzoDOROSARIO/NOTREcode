import { type DrivingSettings, TrustError, type TrustReport } from '@notrecode/runtime-contracts/services'
import { Cause, Effect, Equal, FileSystem, Option, Path, Schema } from 'effect'
import type { NotrecodeConfig } from './config.ts'

const Applied = Schema.fromJsonString(
  Schema.Struct({ project: Schema.NullOr(Schema.String), approvals: Schema.String, plugins: Schema.Record(Schema.String, Schema.Json) }),
)
const decodeApplied = Schema.decodeUnknownOption(Applied)

/** The part of a configuration that decides what a turn may do: approvals, and every plugin's own settings (tools and their sandbox included). */
const appliedOf = (config: NotrecodeConfig) => JSON.stringify({ project: config.project, approvals: config.approvals.mode, plugins: config.plugins.builtin })

/** What stopped the check, for the person who reads the warning: trust says it in its own words and how to go on. */
const reasonOf = <E>(cause: Cause.Cause<E>) => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause))
  return error instanceof TrustError ? `${error.reason}. ${error.hint}` : (Cause.pretty(cause).split('\n')[0] ?? '')
}

/** `DrivingSettings` of one runtime: `load` reads the configuration a trusted project would boot with, from the files. */
export const makeDrivingSettings = Effect.fn('driving settings')(function* <E, F>(options: {
  readonly project: string | null
  /** The configuration files as this runtime reads them now, without what its command line added. */
  readonly current: Effect.Effect<NotrecodeConfig>
  readonly trust: (project: string) => Effect.Effect<TrustReport, E>
  readonly load: (project: string) => Effect.Effect<NotrecodeConfig, F>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const canonical = (project: string) => fs.realPath(project).pipe(Effect.orElseSucceed(() => path.resolve(project)))
  const applied = Effect.map(options.current, appliedOf)

  const compare = (request: { readonly project: string; readonly applied?: string | null }) =>
    Effect.gen(function* () {
      const project = yield* canonical(request.project)
      const here = decodeApplied(request.applied === undefined ? yield* applied : request.applied)
      const booted = Option.getOrNull(Option.map(here, value => value.project))
      if (booted !== null && (yield* canonical(booted)) === project) return undefined
      // A folder that is gone sets nothing.
      if (!(yield* fs.exists(project))) return undefined
      const { status, loads } = yield* options.trust(project)
      if (loads.config === null && loads.plugins.length === 0 && loads.hooks.length === 0) return undefined
      if (status !== 'trusted') return loads.config === null ? undefined : 'its .notrecode/config.json is not trusted, so what it asks for is unknown'
      if (loads.plugins.length > 0 || loads.hooks.length > 0) return 'it loads plugins or hooks of its own'
      if (Option.isNone(here)) return 'it has settings of its own and the other side did not say which it applies'
      const own = decodeApplied(appliedOf(yield* options.load(project)))
      if (Option.isNone(own)) return 'its settings could not be read'
      if (own.value.approvals !== here.value.approvals) return `its approvals are ${own.value.approvals} (approvals.mode), not ${here.value.approvals}`
      // Compared by value: two files that say the same in another order are equal.
      const names = new Set([...Object.keys(own.value.plugins), ...Object.keys(here.value.plugins)])
      const differing = [...names].filter(name => !Equal.equals(own.value.plugins[name] ?? null, here.value.plugins[name] ?? null))

      return differing.length === 0 ? undefined : `it sets plugins.builtin.${differing.toSorted().join(', plugins.builtin.')} differently`
    })

  return {
    project: options.project,
    applied,
    differs: request =>
      compare(request).pipe(
        Effect.map(why => (why === undefined ? undefined : { why, unread: false })),
        // The caller says it, once per run; it asks again, so a warning here would repeat.
        Effect.catchCause(cause =>
          Effect.as(Effect.logDebug(`the settings of ${request.project} could not be compared with the ones applied here`, cause), {
            why: `its settings could not be read: ${reasonOf(cause)}`,
            unread: true,
          }),
        ),
      ),
  } satisfies typeof DrivingSettings.Service
})
