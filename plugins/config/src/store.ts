import { Context, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from 'effect'
import { ConfigStoreFailure } from './contracts.ts'

export type JsonObject = { readonly [key: string]: Schema.Json }

/** One layer of configuration: the installation, a project, or a thread. */
export type ConfigTarget =
  | { readonly scope: 'installation' }
  | { readonly scope: 'project'; readonly project: string }
  | { readonly scope: 'thread'; readonly thread: string }

/**
 * Where configuration documents live (golden rule 6). The file store keeps the runtime's own files; a SQLite table, a
 * Durable Object's storage or a remote KV can implement the same three calls. Documents are raw JSON objects: the
 * registry validates them, so a store never needs to know a Schema.
 */
export interface ConfigStoreShape {
  readonly read: (target: ConfigTarget) => Effect.Effect<Option.Option<JsonObject>, ConfigStoreFailure>
  readonly write: (target: ConfigTarget, document: JsonObject) => Effect.Effect<void, ConfigStoreFailure>
  /** A human-readable location: the file path, or the store's key. */
  readonly location: (target: ConfigTarget) => string
}

export class ConfigStore extends Context.Service<ConfigStore, ConfigStoreShape>()('maocode/config/ConfigStore') {}

const JsonObjectFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

const encode = (document: JsonObject) => `${JSON.stringify(document, null, 2)}\n`

/**
 * The default store: the same files the runtime reads at boot. Installation `<home>/config.json`, project
 * `<project>/.maocode/config.json`, thread `<dataDir>/config/threads/<thread>.json`. Writes go through a temporary file
 * and a rename, so a reader never sees half a document.
 */
const makeFileConfigStore = (options: { readonly home: string; readonly dataDir: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const location = (target: ConfigTarget) => {
      switch (target.scope) {
        case 'installation':
          return path.join(options.home, 'config.json')
        case 'project':
          return path.join(target.project, '.maocode', 'config.json')
        case 'thread':
          return path.join(options.dataDir, 'config', 'threads', `${target.thread.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
      }
    }
    const failure = (file: string, verb: string) => (error: { readonly message: string }) =>
      new ConfigStoreFailure({
        location: file,
        message: `could not ${verb} ${file}: ${error.message}`,
        hint: `Check that ${file} is readable and writable and holds one JSON object; move it away to start from defaults.`,
      })
    const store: ConfigStoreShape = {
      location,
      read: target =>
        Effect.gen(function* () {
          const file = location(target)
          if (!(yield* fs.exists(file))) return Option.none<JsonObject>()
          const text = yield* fs.readFileString(file)
          if (text.trim() === '') return Option.some({})
          return Option.some(yield* Schema.decodeUnknownEffect(JsonObjectFromString)(text))
        }).pipe(Effect.mapError(failure(location(target), 'read'))),
      write: (target, document) =>
        Effect.gen(function* () {
          const file = location(target)
          yield* fs.makeDirectory(path.dirname(file), { recursive: true })
          const temporary = `${file}.${crypto.randomUUID()}.tmp`
          yield* fs.writeFileString(temporary, encode(document))
          yield* fs.rename(temporary, file)
        }).pipe(Effect.mapError(failure(location(target), 'write'))),
    }
    return store
  })

const layerFileConfigStore = (options: { readonly home: string; readonly dataDir: string }) => Layer.effect(ConfigStore, makeFileConfigStore(options))

/** A store in memory: for tests, previews and hosts without a file system (seed it with `initial`). */
const makeMemoryConfigStore = (initial: ReadonlyArray<readonly [ConfigTarget, JsonObject]> = []) =>
  Effect.gen(function* () {
    const keyOf = (target: ConfigTarget) =>
      target.scope === 'installation' ? 'installation' : target.scope === 'project' ? `project:${target.project}` : `thread:${target.thread}`
    const documents = yield* Ref.make(new Map(initial.map(([target, document]) => [keyOf(target), document] as const)))
    const store: ConfigStoreShape = {
      location: target => `memory:${keyOf(target)}`,
      read: target => Effect.map(Ref.get(documents), map => Option.fromNullishOr(map.get(keyOf(target)))),
      write: (target, document) => Ref.update(documents, map => new Map([...map, [keyOf(target), document]])),
    }
    return store
  })

const layerMemoryConfigStore = (initial: ReadonlyArray<readonly [ConfigTarget, JsonObject]> = []) => Layer.effect(ConfigStore, makeMemoryConfigStore(initial))

/** The `ConfigStore` implementations shipped here. A SQLite table or a Durable Object's storage implements the same shape. */
export class ConfigStores {
  static readonly file = makeFileConfigStore
  static readonly fileLayer = layerFileConfigStore
  static readonly memory = makeMemoryConfigStore
  static readonly memoryLayer = layerMemoryConfigStore
}
