import { Context, Effect, FileSystem, Layer, Option, Path, PubSub, Ref, Schema, Stream } from 'effect'
import { ConfigStoreFailure } from './schemas.ts'

export type JsonObject = { readonly [key: string]: Schema.Json }

/**
 * One layer of configuration: the installation, a project, a thread, or a named user profile kept in the home
 * (`project: null`) or committed in a project.
 */
export type ConfigTarget =
  | { readonly scope: 'installation' }
  | { readonly scope: 'project'; readonly project: string }
  | { readonly scope: 'thread'; readonly thread: string }
  | { readonly scope: 'profile'; readonly name: string; readonly project: string | null }

export { ConfigStoreFailure }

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
   * (the file store watches the installation, project, home-profile and project-profile files). The runtime re-reads and
   * applies on each element.
   */
  readonly changes: Stream.Stream<ConfigTarget>
  /** The profile names stored in the home (`project: null`) or in a project, sorted. */
  readonly listProfiles: (where: { readonly project: string | null }) => Effect.Effect<ReadonlyArray<string>, ConfigStoreFailure>
  /** Deletes one document; a missing one is not an error. */
  readonly remove: (target: ConfigTarget) => Effect.Effect<void, ConfigStoreFailure>
}

export class ConfigStore extends Context.Service<ConfigStore, ConfigStoreShape>()('maocode/runtime/ConfigStore') {}

const JsonObjectFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

const encode = (document: JsonObject) => `${JSON.stringify(document, null, 2)}\n`

const profilePrefix = (project: string | null) => `profile:${project ?? '~'}:`

const keyOf = (target: ConfigTarget) => {
  switch (target.scope) {
    case 'installation':
      return 'installation'
    case 'project':
      return `project:${target.project}`
    case 'thread':
      return `thread:${target.thread}`
    case 'profile':
      return `${profilePrefix(target.project)}${target.name}`
  }
}

export interface FileConfigStoreOptions {
  readonly home: string
  /** Where thread documents live (`<dataDir>/config/threads`). Default `<home>/data`. */
  readonly dataDir?: string
  /** The project whose `.maocode/config.json` is watched for outside edits; `null` or omitted watches the installation only. */
  readonly watchProject?: string | null
}

/**
 * The default store: installation `<home>/config.json`, project `<project>/.maocode/config.json`, thread
 * `<dataDir>/config/threads/<thread>.json`, profiles under `<home>/profiles` and `<project>/.maocode/profiles`. Writes go
 * through a temporary file and a rename, so a reader never sees half a document; `changes` watches the installation and
 * project directories and both profile directories for edits made with any editor.
 */
const makeFileConfigStore = (options: FileConfigStoreOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    // audit-justified unbounded-queue: one notification per config write, at human speed; a dropped one would leave a scope unreloaded
    const written = yield* PubSub.unbounded<ConfigTarget>()
    const dataDir = options.dataDir ?? path.join(options.home, 'data')
    const profileDirectory = (project: string | null) => (project === null ? path.join(options.home, 'profiles') : path.join(project, '.maocode', 'profiles'))
    const location = (target: ConfigTarget) => {
      switch (target.scope) {
        case 'installation':
          return path.join(options.home, 'config.json')
        case 'project':
          return path.join(target.project, '.maocode', 'config.json')
        case 'thread':
          return path.join(dataDir, 'config', 'threads', `${target.thread.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
        case 'profile':
          return path.join(profileDirectory(target.project), `${target.name.replace(/[^a-z0-9-]/g, '_')}.json`)
      }
    }
    const failure = (file: string, verb: 'read' | 'write') => (error: { readonly message: string }) =>
      new ConfigStoreFailure({
        location: file,
        reason: verb === 'read' ? 'unreadable' : 'unwritable',
        message: `could not ${verb} ${file}: ${error.message}`,
        hint: `Check that ${file} is readable and writable and holds one JSON object; move it away to start from defaults.`,
      })
    /**
     * One directory's edits, mapped to the target they belong to. When the directory does not exist yet, its parent is
     * watched instead and the directory is picked up once it appears: a boot of a fresh installation has no home until
     * the first write creates it, so watching only an existing directory made that first edit wait for a restart. A
     * directory whose parent is missing too stays unwatched, as before.
     */
    const watchFiles = (directory: string, targetOf: (fileName: string) => Option.Option<ConfigTarget>) =>
      Stream.unwrap(
        Effect.map(
          Effect.orElseSucceed(fs.exists(directory), () => false),
          exists => {
            const parent = path.dirname(directory)
            const name = path.basename(directory)
            const watchable = exists || parent !== directory
            return watchable
              ? fs.watch(exists ? directory : parent).pipe(
                  Stream.flatMap(event => {
                    const changed = path.basename(event.path)
                    if (!exists && changed !== name) return Stream.empty
                    return Option.match(targetOf(changed), { onNone: () => Stream.empty, onSome: target => Stream.make(target) })
                  }),
                  Stream.catchTag('PlatformError', error =>
                    Stream.drain(
                      Stream.fromEffect(
                        Effect.logWarning(
                          `stopped watching ${exists ? directory : parent} for config edits (${error.message}); edits apply at the next \`config.set\` or restart`,
                        ),
                      ),
                    ),
                  ),
                )
              : Stream.empty
          },
        ),
      )
    const watchConfig = (directory: string, target: ConfigTarget) =>
      watchFiles(directory, fileName => (fileName === 'config.json' ? Option.some(target) : Option.none()))
    /** An editor's save of `<dir>/profiles/<name>.json`, so a hand-edited profile applies without a config write. */
    const watchProfiles = (directory: string, project: string | null) =>
      watchFiles(directory, fileName =>
        fileName.endsWith('.json') && !fileName.startsWith('.')
          ? Option.some<ConfigTarget>({ scope: 'profile', name: fileName.slice(0, -'.json'.length), project })
          : Option.none(),
      )
    const watched =
      options.watchProject === undefined || options.watchProject === null
        ? [watchConfig(options.home, { scope: 'installation' }), watchProfiles(path.join(options.home, 'profiles'), null)]
        : [
            watchConfig(options.home, { scope: 'installation' }),
            watchProfiles(path.join(options.home, 'profiles'), null),
            watchConfig(path.join(options.watchProject, '.maocode'), { scope: 'project', project: options.watchProject }),
            watchProfiles(path.join(options.watchProject, '.maocode', 'profiles'), options.watchProject),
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
      listProfiles: where =>
        Effect.gen(function* () {
          const directory = profileDirectory(where.project)
          if (!(yield* fs.exists(directory))) return []
          const entries = yield* fs.readDirectory(directory)
          return entries
            .filter(entry => entry.endsWith('.json'))
            .map(entry => entry.slice(0, -'.json'.length))
            .toSorted()
        }).pipe(Effect.mapError(failure(profileDirectory(where.project), 'read'))),
      remove: target =>
        Effect.gen(function* () {
          const file = location(target)
          if (yield* fs.exists(file)) yield* fs.remove(file)
          yield* PubSub.publish(written, target)
        }).pipe(Effect.mapError(failure(location(target), 'write'))),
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
      listProfiles: where =>
        Effect.map(Ref.get(documents), map =>
          [...map.keys()]
            .filter(key => key.startsWith(profilePrefix(where.project)))
            .map(key => key.slice(profilePrefix(where.project).length))
            .toSorted(),
        ),
      remove: target =>
        Effect.andThen(
          Ref.update(documents, map => new Map([...map].filter(([key]) => key !== keyOf(target)))),
          PubSub.publish(written, target),
        ),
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
  /** The key prefix every profile of the home (`null`) or a project shares. */
  static readonly profilePrefix = profilePrefix
}
