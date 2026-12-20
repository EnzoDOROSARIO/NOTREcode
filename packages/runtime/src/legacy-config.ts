import type { JsonObject } from '@notrecode/runtime-contracts/services'
import { Record } from 'effect'

type Json = JsonObject[string]

const isObject = (value: Json | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `fleet.compute.<provider>` before d01f656f, and the built-in entry that holds it now. */
const computeProviders = new Map([
  ['local', 'compute-local'],
  ['ssh', 'compute-ssh'],
  ['docker', 'compute-docker'],
  ['hetzner', 'compute-hetzner'],
  ['microvm', 'compute-microvm'],
])

/** One legacy section as a built-in entry: `enabled` stays the switch, every other key becomes the entry's `config`. */
const entryOf = (section: JsonObject): JsonObject => {
  const { enabled, ...config } = section
  const switched: JsonObject = enabled === undefined ? {} : { enabled }
  return Object.keys(config).length === 0 ? switched : { ...switched, config }
}

/** `base` with `extra` filled in where `base` has no value: a key already set at the new place wins over the legacy one. */
const fillIn = (base: JsonObject, extra: JsonObject): JsonObject => ({
  ...base,
  ...Record.map(extra, (value, key) => {
    const current = base[key]
    return current === undefined ? value : isObject(current) && isObject(value) ? fillIn(current, value) : current
  }),
})

/** The built-in entries a legacy top-level `fleet` (with its `compute`) and `federation` stand for. */
const entriesOf = (document: JsonObject): ReadonlyArray<readonly [string, JsonObject]> => {
  const entries: Array<readonly [string, JsonObject]> = []
  const fleet = document['fleet']
  if (isObject(fleet)) {
    const { compute, ...rest } = fleet
    entries.push(['fleet', entryOf(rest)])
    if (isObject(compute)) {
      const { microvmCloud, ...computeRest } = compute
      const providerOf = ([key, value]: readonly [string, Json]) => (isObject(value) ? computeProviders.get(key) : undefined)
      for (const [key, value] of Object.entries(computeRest)) {
        const provider = providerOf([key, value])
        if (provider !== undefined && isObject(value)) entries.push([provider, entryOf(value)])
      }
      entries.push(['compute', entryOf(Record.filter(computeRest, (value, key) => providerOf([key, value]) === undefined))])
      if (isObject(microvmCloud)) {
        const { enabled, ...cloud } = microvmCloud
        if (enabled !== false) entries.push(['compute-microvm', { ...(enabled === true ? { enabled } : {}), config: { cloud } }])
      }
    }
  }
  const federation = document['federation']
  if (isObject(federation)) entries.push(['federation', entryOf(federation)])
  return entries
}

/** Built-in entries whose id changed, and the entry each one becomes under its current id. */
const renamedEntries: ReadonlyMap<string, (entry: JsonObject) => readonly [string, JsonObject]> = new Map([
  ['discovery', (entry: JsonObject) => ['federation-discovery', entry] as const],
])

/** The entries `builtin` still holds under a former id, each with what it becomes. */
const renamedIn = (builtin: JsonObject) =>
  [...renamedEntries].flatMap(([id, rename]) => {
    const entry = builtin[id]
    return isObject(entry) ? [{ id, entry: rename(entry) }] : []
  })

/**
 * An installation document written before fleet, compute and federation became built-in entries (d01f656f): their
 * top-level sections move into `plugins.builtin.<id>`, each value kept, so the server still starts on it. An entry stored
 * under a built-in's former id moves to its current one the same way. A value already set at the new place wins.
 * Unchanged when the document has none of them.
 */
interface Migrated {
  readonly document: JsonObject
  /** The legacy keys that were moved (`fleet`, `plugins.builtin.discovery`); empty when the document had none. */
  readonly moved: ReadonlyArray<string>
}

const migrate = (document: JsonObject): Migrated => {
  const { fleet: _fleet, federation: _federation, ...kept } = document
  const plugins = isObject(kept['plugins']) ? kept['plugins'] : {}
  const builtin = isObject(plugins['builtin']) ? plugins['builtin'] : {}
  const legacy = ['fleet', 'federation'].filter(key => key in document)
  const renamed = renamedIn(builtin)
  if (legacy.length === 0 && renamed.length === 0) return { document, moved: [] }
  const formerIds = renamed.map(each => each.id)
  const next = [...entriesOf(document), ...renamed.map(each => each.entry)].reduce(
    (merged: JsonObject, [id, entry]) => {
      const current = merged[id]
      return { ...merged, [id]: isObject(current) ? fillIn(current, entry) : entry }
    },
    Record.filter(builtin, (_, id) => !formerIds.includes(id)),
  )
  return { document: { ...kept, plugins: { ...plugins, builtin: next } }, moved: [...legacy, ...formerIds.map(id => `plugins.builtin.${id}`)] }
}

/** Settings written under a retired layout or a built-in's former id, read the way they are kept now. */
export class LegacyConfig {
  static readonly migrate = migrate
}
