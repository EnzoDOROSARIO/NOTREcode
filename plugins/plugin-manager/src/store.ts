import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { IsolationGrant } from '@maocode/plugin-host'
import { type FileChange, Lockfile, type LockEntry, PluginOperationFailed } from './contracts.ts'

const encoder = new TextEncoder()

/** Never part of a plugin's content: VCS metadata and installed dependencies. */
const skipped = new Set(['.git', 'node_modules', '.DS_Store'])

const failed = (message: string, hint: string) => new PluginOperationFailed({ message, hint })

/** Any platform or crypto failure becomes a `PluginOperationFailed` with the recovery path. */
const orFail =
  (hint: string) =>
  <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(effect, error => (error instanceof PluginOperationFailed ? error : failed(error.message, hint)))

/** Relative POSIX paths of every file under `root`, sorted, without `.git` and `node_modules`. */
const listFiles = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const out: Array<string> = []
    const walk = (relative: string): Effect.Effect<void, import('effect').PlatformError.PlatformError> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectoryEntries(path.join(root, relative))
        for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name))) {
          if (skipped.has(entry.name)) continue
          const child = relative === '' ? entry.name : `${relative}/${entry.name}`
          if (entry.type === 'Directory') yield* walk(child)
          else if (entry.type === 'File') out.push(child)
        }
      })
    yield* walk('')
    return out
  })

/** `sha256-<hex>` over each file's relative path and content hash: the same tree gives the same integrity anywhere. */
const contentHash = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const digest = yield* Digest.Digest
    const files = yield* listFiles(root)
    const lines = yield* Effect.forEach(
      files,
      file =>
        Effect.map(
          Effect.flatMap(fs.readFile(path.join(root, file)), bytes => digest.digestHex(Digest.sha256, bytes)),
          hash => `${file}\0${hash}`,
        ),
      { concurrency: 16 },
    )
    return `sha256-${yield* digest.digestHex(Digest.sha256, encoder.encode(lines.join('\n')))}`
  })

const copyTree = (options: { readonly from: string; readonly to: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const file of yield* listFiles(options.from)) {
      const target = path.join(options.to, file)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.copyFile(path.join(options.from, file), target)
    }
  })

const JsonText = Schema.fromJsonString(Schema.Json)
const JsonObject = Schema.Record(Schema.String, Schema.Json)
export type JsonObject = typeof JsonObject.Type

const isObject = Schema.is(JsonObject)

/** A JSON file as an object; missing means `{}`. */
const readJsonObject = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(file))) return Option.none<JsonObject>()
    const value = yield* Schema.decodeUnknownEffect(JsonText)(yield* fs.readFileString(file)).pipe(
      Effect.mapError(error => failed(`${file} is not valid JSON: ${error.message}`, 'Fix the JSON syntax, or move the file away to start from defaults.')),
    )
    if (!isObject(value)) return yield* failed(`${file} does not hold a JSON object`, 'Fix the file so it holds one JSON object.')
    return Option.some(value)
  })

const writeText = (file: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    const temporary = `${file}.${Date.now().toString(36)}.tmp`
    yield* fs.writeFileString(temporary, text)
    yield* fs.rename(temporary, file)
  })

const writeJson = (file: string, value: Schema.Json) => writeText(file, `${JSON.stringify(value, null, 2)}\n`)

/** A file's text, or none when it is missing: what a rollback writes back. */
const snapshot = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return (yield* fs.exists(file)) ? Option.some(yield* fs.readFileString(file)) : Option.none<string>()
  })

const restore = (file: string, previous: Option.Option<string>) =>
  Effect.gen(function* () {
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

/** Removes `plugins.installed.<id>` entirely. */
const withoutInstalled = (config: JsonObject, id: string): JsonObject =>
  withPluginSetting({
    config: withPluginSetting({ config, section: 'installed', id, key: 'enabled', value: undefined }),
    section: 'installed',
    id,
    key: 'config',
    value: undefined,
  })

const decodeLock = Schema.decodeUnknownEffect(Schema.fromJsonString(Lockfile))

const emptyLock: Lockfile = { lockfileVersion: 1, plugins: {} }

const readLock = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(file))) return emptyLock
    return yield* decodeLock(yield* fs.readFileString(file)).pipe(
      Effect.mapError(error =>
        failed(`${file} is not a valid lockfile: ${error.message}`, 'Restore it from version control, or delete it and install the plugins again.'),
      ),
    )
  })

const encodeLock = Schema.encodeSync(Schema.fromJsonString(Lockfile))

/** The text `encodeLock` printed, read back as plain JSON so it can be written out indented. */
const readBackJson = Schema.decodeUnknownSync(JsonText)

/** Sorted by id, so the same set of plugins always writes the same bytes. */
const writeLock = (file: string, lock: Lockfile) =>
  writeText(
    file,
    `${JSON.stringify(
      readBackJson(
        encodeLock({ lockfileVersion: 1, plugins: Object.fromEntries(Object.entries(lock.plugins).sort(([left], [right]) => left.localeCompare(right))) }),
      ),
      null,
      2,
    )}\n`,
  )

const contentDirectory = (integrity: string) => `content/${integrity.slice('sha256-'.length, 'sha256-'.length + 16)}`

/**
 * The plugin file the plugin host loads for an installed plugin. It points at an immutable, content-addressed directory,
 * so an update is a new file content (a new hot-plugin version, with history and revert) and every module it imports has a
 * new URL. With an `isolation` grant (the plugin is not trusted) it holds no import at all: it tells the host to run the
 * entry in its own permission-limited process, so a grant change is a new version too.
 */
/** What a trusted plugin written in another language may do: everything a TypeScript one in-process could. */
const trustedGrant: IsolationGrant = { read: [], write: ['/'], childProcess: true, net: true, secrets: [], operations: ['*'] }

const shimText = (options: { readonly id: string; readonly entry: LockEntry; readonly source: string; readonly isolation?: IsolationGrant }) => {
  const target = `./${contentDirectory(options.entry.integrity)}/${options.entry.entry}`
  const kind = options.entry.kind
  if (kind !== undefined) {
    const polyglot = {
      id: options.id,
      version: options.entry.version,
      kind,
      root: `./${contentDirectory(options.entry.integrity)}`,
      entry: kind === 'stdio' ? (options.entry.command ?? [options.entry.entry]) : [options.entry.entry],
      grant: options.isolation ?? trustedGrant,
    }
    return `// Generated by the plugin manager for ${options.id} from ${options.source}; a ${kind} plugin the language host runs confined to what the user granted (mao plugins permissions ${options.id}).
// integrity ${options.entry.integrity}
export const polyglot = ${JSON.stringify(polyglot, null, 2)}
`
  }
  if (options.isolation !== undefined) {
    const isolated = {
      id: options.id,
      version: options.entry.version,
      root: `./${contentDirectory(options.entry.integrity)}`,
      entry: options.entry.entry,
      grant: options.isolation,
    }
    return `// Generated by the plugin manager for ${options.id} from ${options.source}; it runs isolated with what the user granted (mao plugins permissions ${options.id}).
// integrity ${options.entry.integrity}
export const isolated = ${JSON.stringify(isolated, null, 2)}
`
  }
  return `// Generated by the plugin manager for ${options.id} from ${options.source}; edit config, not this file.
// integrity ${options.entry.integrity}
import * as entry from '${target}'

export default entry.default
export const check = entry.check
`
}

const describeChange = (file: string, change: string): FileChange => ({ file, change })

/** Files the plugin manager owns: content trees and their hashes, the lockfile, config file edits and shims. */
export class Store {
  static readonly failed = failed
  static readonly orFail = orFail
  static readonly listFiles = listFiles
  static readonly contentHash = contentHash
  static readonly copyTree = copyTree
  static readonly readJsonObject = readJsonObject
  static readonly writeJson = writeJson
  static readonly snapshot = snapshot
  static readonly restore = restore
  static readonly pluginSettings = pluginSettings
  static readonly withPluginSetting = withPluginSetting
  static readonly withoutInstalled = withoutInstalled
  static readonly readLock = readLock
  static readonly writeLock = writeLock
  static readonly contentDirectory = contentDirectory
  static readonly shimText = shimText
  static readonly describeChange = describeChange
}
