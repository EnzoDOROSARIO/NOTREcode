import { Cause, Effect, Schema } from 'effect'
import type { BuiltinPlugin } from './builtins.ts'
import { requiredPlugins } from './manifest.ts'

/**
 * Test-only helpers for a boot that stands in for the tooling a default installation ships.
 *
 * The landing queue ships on, and `requires.plugins` is a dependency: enabling it turns on `workspace`, which turns on
 * `tools` (approvals, the file and shell tools, the workspace records). A test that mounts its own stand-in for any of
 * that — a fixture `workspace.root`, an approval policy with its own mode, a placeholder `landing.enqueue`, a scratch
 * directory for the checks it declares — would then have two implementations of the same operation, and the whole
 * generation is rejected (`ImplConflict`, `DuplicateOperation`). Leave all three out instead of one.
 */

/** The entries the landing queue drags in: the queue, the workspace it lands from, and the tools it scopes. */
const toolingBuiltins: ReadonlyArray<string> = ['integration-queue', 'workspace', 'tools']

/**
 * `entries` without `toolingBuiltins`: what a test's own boot filters the distribution through before it appends its
 * stand-ins (`builtins: distribution => [...withoutToolingBuiltins(distribution), …]`).
 */
export const withoutToolingBuiltins = <Entry extends { readonly id: string }>(entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> =>
  entries.filter(entry => !toolingBuiltins.includes(entry.id))

/** A case reached an operation of a built-in its boot leaves out. */
class BuiltinNotBooted extends Schema.TaggedError<BuiltinNotBooted>()('BuiltinNotBooted', {
  message: Schema.String,
  hint: Schema.String,
  cause: Schema.Unknown,
}) {}

/** The operation a failure says nobody registered: a call to it, or a plugin that contributes to it. */
const missingOperation = /(?:contributions target unknown operation (\S+):|(\S+) is not registered in this generation)/u

/**
 * A boot of only the built-ins a test's cases call, for a file whose point is one plugin and not the whole set together:
 * the first boot of a worker imports every built-in it hosts, which is seconds on a loaded machine.
 *
 * - `entries` is the profile's `builtins`: the entries `ids` name and, transitively, what they require. An id the
 *   distribution does not ship fails the boot.
 * - `named` wraps the session with the runtime already provided. When it fails because an operation is not registered,
 *   the failure names the left-out built-in that defines it, so the fix is one more id.
 */
export const onlyBuiltins = (ids: ReadonlyArray<string>) => {
  let leftOut: ReadonlyArray<BuiltinPlugin> = []
  const entries = (distribution: ReadonlyArray<BuiltinPlugin>): ReadonlyArray<BuiltinPlugin> => {
    const byId = new Map(distribution.map(entry => [entry.id, entry]))
    const kept = new Set(ids)
    // A set visits what is added while it is walked, so this closes over the requirements of requirements.
    for (const id of kept) {
      const entry = byId.get(id)
      if (entry === undefined) throw new Error(`onlyBuiltins: no built-in is called "${id}"`)
      for (const required of requiredPlugins(entry.manifest ?? {})) kept.add(required.id)
    }
    leftOut = distribution.filter(entry => !kept.has(entry.id))

    // A test that names an opt-in built-in wants it on; the boot itself turns on what an enabled one requires.
    return distribution.filter(entry => kept.has(entry.id)).map(entry => (ids.includes(entry.id) ? { ...entry, enabledByDefault: true } : entry))
  }
  const definers = (operation: string) =>
    Effect.filter(leftOut, entry =>
      entry.resolve({}).pipe(
        Effect.map(plugins => plugins.some(plugin => plugin.operations?.some(each => each.id === operation) === true)),
        // One that needs settings to load cannot be asked: the original failure still names the operation.
        Effect.catchCause(() => Effect.succeed(false)),
      ),
    )
  const named = <A, E, R>(session: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.catchCause(session, cause => {
      const found = missingOperation.exec(Cause.pretty(cause))
      const operation = found?.[1] ?? found?.[2]
      if (operation === undefined) return Effect.failCause(cause)

      return Effect.flatMap(definers(operation), missing =>
        missing.length === 0
          ? Effect.failCause(cause)
          : Effect.die(
              new BuiltinNotBooted({
                message: `${operation} needs the built-in "${missing.map(entry => entry.id).join('", "')}", which this test does not boot`,
                hint: 'Add it to the ids onlyBuiltins takes.',
                cause: Cause.squash(cause),
              }),
            ),
      )
    })

  return { entries, named }
}
