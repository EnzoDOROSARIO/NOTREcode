import { ApprovalMode, ApprovalModes } from '@notrecode/runtime-contracts/approvals'
import { type DrivingSettings, TrustError, type TrustReport } from '@notrecode/runtime-contracts/services'
import { Cause, Effect, Equal, FileSystem, Option, Path, Schema } from 'effect'
import type { NotrecodeConfig } from './config.ts'

const Applied = Schema.fromJsonString(
  Schema.Struct({
    project: Schema.NullOr(Schema.String),
    approvals: ApprovalMode,
    plugins: Schema.Record(Schema.String, Schema.Json),
    /**
     * The settings that come from `project`'s own files or from a profile a person assigned to it: a project that sets
     * nothing does not have them. An approval mode counts when it asks less than the installation's; of two plugin
     * settings which is looser cannot be told, so any difference counts.
     */
    fromProject: Schema.Array(Schema.String),
  }),
)
const decodeApplied = Schema.decodeUnknownOption(Applied)

/** The part of a configuration that decides what a turn may do: approvals, and every plugin's own settings (tools and their sandbox included). */
const appliedOf = (config: NotrecodeConfig, installationOnly: NotrecodeConfig) =>
  JSON.stringify({
    project: config.project,
    approvals: config.approvals.mode,
    plugins: config.plugins.builtin,
    fromProject: [
      ...(ApprovalModes.stricter(config.approvals.mode, installationOnly.approvals.mode) === config.approvals.mode ? [] : ['approvals.mode']),
      ...differingIn(config.plugins.builtin, installationOnly.plugins.builtin),
    ],
  })

/** The plugins whose settings differ, by setting name, compared by value: two files that say the same in another order are equal. */
const differingIn = <A>(left: Readonly<Record<string, A>>, right: Readonly<Record<string, A>>) =>
  [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter(name => !Equal.equals(left[name] ?? null, right[name] ?? null))
    .toSorted()
    .map(name => `plugins.builtin.${name}`)

/** What stopped the check, for the person who reads the warning: trust says it in its own words and how to go on. */
const reasonOf = <E>(cause: Cause.Cause<E>) => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause))
  return error instanceof TrustError ? `${error.reason}. ${error.hint}` : (Cause.pretty(cause).split('\n')[0] ?? '')
}

const untrustedWhy = 'its .notrecode/config.json is not trusted, so what it asks for is unknown'

/** `DrivingSettings` of one runtime: `load` reads the configuration a trusted project would boot with, from the files. */
export const makeDrivingSettings = Effect.fn('driving settings')(function* <E, F>(options: {
  readonly project: string | null
  /**
   * The configuration files this runtime applies now, without what its command line added; and what the installation says
   * without this project, read at the same moment. `profiled` are the projects a person assigned a profile to.
   */
  readonly current: Effect.Effect<{
    readonly file: NotrecodeConfig
    readonly installationOnly: NotrecodeConfig
    readonly profiled: ReadonlyArray<string>
  }>
  readonly trust: (project: string) => Effect.Effect<TrustReport, E>
  readonly load: (project: string) => Effect.Effect<NotrecodeConfig, F>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const canonical = (project: string) => fs.realPath(project).pipe(Effect.orElseSucceed(() => path.resolve(project)))
  const applied = Effect.map(options.current, current => appliedOf(current.file, current.installationOnly))

  const compare = (request: { readonly project: string; readonly applied?: string | null }) =>
    Effect.gen(function* () {
      const project = yield* canonical(request.project)
      const here = decodeApplied(request.applied === undefined ? yield* applied : request.applied)
      const booted = Option.getOrNull(Option.map(here, value => value.project))
      if (booted !== null && (yield* canonical(booted)) === project) return undefined
      // A folder that is gone sets nothing.
      if (!(yield* fs.exists(project))) return undefined
      const { status, loads } = yield* options.trust(project)
      const filesSetNothing = loads.config === null && (status !== 'trusted' || (loads.plugins.length === 0 && loads.hooks.length === 0))
      // An assigned profile counts only in a trusted project, as when a process starts there.
      const profiled = status === 'trusted' && (yield* Effect.forEach((yield* options.current).profiled, canonical)).includes(project)
      if (filesSetNothing && !profiled) {
        // What this process got from its own project is not that project's: a sandbox its files switch off stays off here.
        const added = Option.match(here, { onNone: (): ReadonlyArray<string> => [], onSome: value => value.fromProject })
        return added.length === 0 ? undefined : `it runs with ${added.join(', ')} from ${booted}, which ${project} does not set`
      }
      if (status !== 'trusted') return untrustedWhy
      if (loads.plugins.length > 0 || loads.hooks.length > 0) return 'it loads plugins or hooks of its own'
      if (Option.isNone(here)) return 'it has settings of its own and the other side did not say which it applies'
      const own = yield* options.load(project)
      const theirs = decodeApplied(appliedOf(own, own))
      if (Option.isNone(theirs)) return 'its settings could not be read'
      const between = booted === null ? '' : ` in ${project} and in ${booted}, where it runs`
      if (theirs.value.approvals !== here.value.approvals) return `approvals.mode differs${between}`
      const differing = differingIn(theirs.value.plugins, here.value.plugins)

      return differing.length === 0 ? undefined : `${differing.join(', ')} ${differing.length === 1 ? 'differs' : 'differ'}${between}`
    })

  return {
    project: options.project,
    applied,
    trusted: project =>
      Effect.flatMap(canonical(project), options.trust).pipe(
        Effect.map(({ status }) => status === 'trusted'),
        Effect.catchCause(cause => Effect.as(Effect.logDebug(`whether ${project} is trusted could not be read`, cause), false)),
      ),
    differs: request =>
      compare(request).pipe(
        Effect.map(why => (why === undefined ? undefined : { why, unread: false, untrusted: why === untrustedWhy })),
        // The caller says it, once per run; it asks again, so a warning here would repeat.
        Effect.catchCause(cause =>
          Effect.as(Effect.logDebug(`the settings of ${request.project} could not be compared with the ones applied here`, cause), {
            why: `its settings could not be read: ${reasonOf(cause)}`,
            unread: true,
            untrusted: false,
          }),
        ),
      ),
  } satisfies typeof DrivingSettings.Service
})
