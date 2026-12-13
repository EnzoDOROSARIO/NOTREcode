import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { type FileChange, PluginOperationFailed } from './plugin-switch-contracts.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * Reading and writing the plugin switches of a config file as JSON, with a snapshot to put it back: what the core
 * runtime's `plugins.enable` / `plugins.disable` and the plugin manager both write through.
 */

const failed = (message: string, hint: string) => new PluginOperationFailed({ message, hint })

const JsonText = Schema.fromJsonString(Schema.Json)
const JsonObject = Schema.Record(Schema.String, Schema.Json)
export type JsonObject = typeof JsonObject.Type

const isObject = Schema.is(JsonObject)

/** A JSON file as an object; missing means none. */
const readJsonObject = Effect.fn('config file read')(function* (file: string) {
  // The span names its file, so a trace tells the onboarding state read from the installation's settings.
  yield* Effect.annotateCurrentSpan('file', file)
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(file))) return Option.none<JsonObject>()
  const value = yield* Schema.decodeUnknownEffect(JsonText)(yield* fs.readFileString(file)).pipe(
    Effect.mapError(error => failed(`${file} is not valid JSON: ${error.message}`, 'Fix the JSON syntax, or move the file away to start from defaults.')),
  )
  if (!isObject(value)) return yield* failed(`${file} does not hold a JSON object`, 'Fix the file so it holds one JSON object.')

  return Option.some(value)
})

const writeText = Effect.fn('config file write')(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  const temporary = `${file}.${WallClock.currentTimeMillis().toString(36)}.tmp`
  yield* fs.writeFileString(temporary, text)
  yield* fs.rename(temporary, file)
})

const writeJson = (file: string, value: Schema.Json) => writeText(file, `${JSON.stringify(value, null, 2)}\n`)

/** A file's text, or none when it is missing: what a rollback writes back. */
const snapshot = Effect.fn('runtime snapshot')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem

  return (yield* fs.exists(file)) ? Option.some(yield* fs.readFileString(file)) : Option.none<string>()
})

const restore = Effect.fn('runtime restore')(function* (file: string, previous: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem
  if (Option.isSome(previous)) return yield* fs.writeFileString(file, previous.value)
  if (yield* fs.exists(file)) yield* fs.remove(file)
})

const objectAt = (value: Schema.Json | undefined): JsonObject => (isObject(value) ? value : {})

/** `plugins.<section>.<id>` of a config file object. */
const pluginSettings = (config: JsonObject, section: 'builtin' | 'installed', id: string) => objectAt(objectAt(objectAt(config['plugins'])[section])[id])

/**
 * Sets (or with `undefined` removes) one key of `plugins.<section>.<id>` and returns the new file object; every
 * other key of the file stays as it was. Empty objects left behind are pruned.
 */
const withPluginSetting = (options: {
  readonly config: JsonObject
  readonly section: 'builtin' | 'installed'
  readonly id: string
  readonly key: 'enabled' | 'config'
  readonly value: Schema.Json | undefined
}): JsonObject => {
  const plugins = objectAt(options.config['plugins'])
  const section = objectAt(plugins[options.section])
  const { [options.key]: _previous, ...rest } = objectAt(section[options.id])
  const entry = options.value === undefined ? rest : { ...rest, [options.key]: options.value }
  const { [options.id]: _old, ...others } = section
  const nextSection = Object.keys(entry).length === 0 ? others : { ...others, [options.id]: entry }
  const { [options.section]: _section, ...otherPlugins } = plugins
  const nextPlugins = Object.keys(nextSection).length === 0 ? otherPlugins : { ...otherPlugins, [options.section]: nextSection }
  const { plugins: _plugins, ...file } = options.config
  return Object.keys(nextPlugins).length === 0 ? file : { ...file, plugins: nextPlugins }
}

const describeChange = (file: string, change: string): FileChange => ({ file, change })

export class ConfigFile {
  static readonly failed = failed
  static readonly readJsonObject = readJsonObject
  static readonly writeText = writeText
  static readonly writeJson = writeJson
  static readonly snapshot = snapshot
  static readonly restore = restore
  static readonly pluginSettings = pluginSettings
  static readonly withPluginSetting = withPluginSetting
  static readonly describeChange = describeChange
}
