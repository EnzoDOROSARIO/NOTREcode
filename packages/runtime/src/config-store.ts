import { Context, Effect, FileSystem, Layer, Option, Path, PubSub, Ref, Schema, Stream } from 'effect'

export type JsonObject = { readonly [key: string]: Schema.Json }

/** One layer of configuration: the installation, a project, or a thread. */
export type ConfigTarget =
  | { readonly scope: 'installation' }
  | { readonly scope: 'project'; readonly project: string }
  | { readonly scope: 'thread'; readonly thread: string }

/** A store could not read or write a document. `malformed`: it holds something that is not one JSON object. */
export class ConfigStoreFailure extends Schema.TaggedError<ConfigStoreFailure>()('ConfigStoreFailure', {
  location: Schema.String,
  message: Schema.String,
  hint: Schema.String,
  reason: Schema.optionalKey(Schema.Literals(['unreadable', 'malformed', 'unwritable'])),
}) {}

/**
 * Where configuration documents live (golden rule 6). The runtime boots and reloads from it, and `@maocode/config`
 * writes through it, so a SQLite table, a Durable Object's storage or a remote KV replaces the files with no runtime
 * change. Documents are raw JSON objects: the reader validates them, so a store never needs to know a Schema.
 */
export interface ConfigStoreShape {
  readonly read: (target: ConfigTarget) => Effect.Effect<Option.Option<JsonObject>, ConfigStoreFailure>
  readonly write: (target: ConfigTarget, document: JsonObject) => Effect.Effect<void, ConfigStoreFailure>
  /** A human-readable location: the file path, or the store's key. */
  readonly location: (target: ConfigTarget) => string
  /**
   * Targets whose document may have changed: every write made through this store, plus outside edits a store can see
   * (the file store watches the installation and project files). The runtime re-reads and applies on each element.
   */
  readonly changes: Stream.Stream<ConfigTarget>
}

export class ConfigStore extends Context.Service<ConfigStore, ConfigStoreShape>()('maocode/runtime/ConfigStore') {}

const JsonObjectFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

const encode = (document: JsonObject) => `${JSON.stringify(document, null, 2)}\n`

const keyOf = (target: ConfigTarget) =>
  target.scope === 'installation' ? 'installation' : target.scope === 'project' ? `project:${target.project}` : `thread:${target.thread}`

export interface FileConfigStoreOptions {
  readonly home: string
  /** Where thread documents live (`<dataDir>/config/threads`). Default `<home>/data`. */
  readonly dataDir?: string
  /** The project whose `.maocode/config.json` is watched for outside edits; `null` or omitted watches the installation only. */
  readonly watchProject?: string | null
}

/**
 * The default store: installation `<home>/config.json`, project `<project>/.maocode/config.json`, thread
 * `<dataDir>/config/threads/<thread>.json`. Writes go through a temporary file and a rename, so a reader never sees half a
 * document; `changes` watches the installation and project directories for edits made with any editor.
 */
const makeFileConfigStore = (options: FileConfigStoreOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    // audit-justified unbounded-queue: one notification per config write, at human speed; a dropped one would leave a scope unreloaded
    const written = yield* PubSub.unbounded<ConfigTarget>()
    const dataDir = options.dataDir ?? path.join(options.home, 'data')
    const location = (target: ConfigTarget) => {
      switch (target.scope) {
        case 'installation':
          return path.join(options.home, 'config.json')
        case 'project':
          return path.join(target.project, '.maocode', 'config.json')
        case 'thread':
          return path.join(dataDir, 'config', 'threads', `${target.thread.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
      }
    }
    const failure = (file: string, verb: 'read' | 'write') => (error: { readonly message: string }) =>
      new ConfigStoreFailure({
        location: file,
        reason: verb === 'read' ? 'unreadable' : 'unwritable',
        message: `could not ${verb} ${file}: ${error.message}`,
        hint: `Check that ${file} is readable and writable and holds one JSON object; move it away to start from defaults.`,
      })
    /** One directory's `config.json` edits, as the target they belong to. A missing directory is not watched. */
    const watchDirectory = (directory: string, target: ConfigTarget) =>
      Stream.unwrap(
        Effect.map(
          Effect.orElseSucceed(fs.exists(directory), () => false),
          exists =>
            exists
              ? fs.watch(directory).pipe(
                  Stream.filter(event => path.basename(event.path) === 'config.json'),
                  Stream.as(target),
                  Stream.catchTag('PlatformError', error =>
                    Stream.drain(
                      Stream.fromEffect(
                        Effect.logWarning(
                          `stopped watching ${directory} for config edits (${error.message}); edits apply at the next \`config.set\` or restart`,
                        ),
                      ),
                    ),
                  ),
                )
              : Stream.empty,
        ),
      )
    const watched =
      options.watchProject === undefined || options.watchProject === null
        ? [watchDirectory(options.home, { scope: 'installation' })]
        : [
            watchDirectory(options.home, { scope: 'installation' }),
            watchDirectory(path.join(options.watchProject, '.maocode'), { scope: 'project', project: options.watchProject }),
          ]
    const store: ConfigStoreShape = {
      location,
      read: target =>
        Effect.gen(function* () {
          const file = location(target)
          if (!(yield* fs.exists(file))) return Option.none<JsonObject>()
          const text = yield* fs.readFileString(file)
          if (text.trim() === '') return Option.some({})
          return Option.some(
            yield* Schema.decodeUnknownEffect(JsonObjectFromString)(text).pipe(
              Effect.mapError(
                error =>
                  new ConfigStoreFailure({
                    location: file,
                    reason: 'malformed',
                    message: `${file}: not a JSON object (${error.message})`,
                    hint: 'Fix the JSON syntax, or move the file away to start from defaults.',
                  }),
              ),
            ),
          )
        }).pipe(Effect.catchTag('PlatformError', failure(location(target), 'read'))),
      write: (target, document) =>
        Effect.gen(function* () {
          const file = location(target)
          yield* fs.makeDirectory(path.dirname(file), { recursive: true })
          const temporary = `${file}.${crypto.randomUUID()}.tmp`
          yield* fs.writeFileString(temporary, encode(document))
          yield* fs.rename(temporary, file)
          yield* PubSub.publish(written, target)
        }).pipe(Effect.mapError(failure(location(target), 'write'))),
      changes: Stream.mergeAll([Stream.fromPubSub(written), ...watched], { concurrency: 'unbounded' }),
    }
    return store
  })

/** A store in memory: for tests, previews and hosts without a file system (seed it with `initial`). */
const makeMemoryConfigStore = (initial: ReadonlyArray<readonly [ConfigTarget, JsonObject]> = []) =>
  Effect.gen(function* () {
    const documents = yield* Ref.make(new Map(initial.map(([target, document]) => [keyOf(target), document] as const)))
    // audit-justified unbounded-queue: one notification per config write, at human speed; a dropped one would leave a scope unreloaded
    const written = yield* PubSub.unbounded<ConfigTarget>()
    const store: ConfigStoreShape = {
      location: target => `memory:${keyOf(target)}`,
      read: target => Effect.map(Ref.get(documents), map => Option.fromNullishOr(map.get(keyOf(target)))),
      write: (target, document) =>
        Effect.andThen(
          Ref.update(documents, map => new Map([...map, [keyOf(target), document]])),
          PubSub.publish(written, target),
        ),
      changes: Stream.fromPubSub(written),
    }
    return store
  })

/** The `ConfigStore` implementations shipped here, and the key a SQLite or Durable Object store files a target under (`keyOf`). */
export class ConfigStores {
  static readonly file = makeFileConfigStore
  static readonly fileLayer = (options: FileConfigStoreOptions) => Layer.effect(ConfigStore, makeFileConfigStore(options))
  static readonly memory = makeMemoryConfigStore
  static readonly memoryLayer = (initial: ReadonlyArray<readonly [ConfigTarget, JsonObject]> = []) => Layer.effect(ConfigStore, makeMemoryConfigStore(initial))
  static readonly keyOf = keyOf
}
