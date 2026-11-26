import { CurrentInvocation, defineOperation } from '@maocode/kernel'
import { Cause, Clock, Config, Context, Effect, FileSystem, Option, Path, type PlatformError, Ref, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { isInstallationHome, PluginSourceName } from './config.ts'

/**
 * Project trust (plan 08 floor 4, plan 11 G9): a repository's `.maocode/` — its config, its plugin directory and the
 * plugin directories the config declares — may only load after a human trusts that directory. A project whose `.claude/` or
 * `.codex/` declares hooks needs trust too (each hook still needs its own approval). A grant is pinned to a
 * fingerprint of those files, so a trusted project that changes asks again.
 */

const trustLevels = ['trusted', 'untrusted', 'changed'] as const
export const TrustLevel = Schema.Literals(trustLevels)
export type TrustLevel = typeof TrustLevel.Type

/** Why a project is trusted: a stored human grant, `trust.default: "trusted"`, `MAOCODE_TRUST_ALL=1`, or nothing to load. */
const trustSources = ['store', 'default', 'environment', 'nothing-to-load', 'none'] as const
export const TrustSource = Schema.Literals(trustSources)
export type TrustSource = typeof TrustSource.Type

/** The project config file and the top-level keys it sets, so `trust.status` can say what would load. */
export const TrustConfigFile = Schema.Struct({ path: Schema.String, keys: Schema.Array(Schema.String) })
export type TrustConfigFile = typeof TrustConfigFile.Type

/** A directory that would be a plugin source once the project is trusted. */
export const TrustLoadDirectory = Schema.Struct({ name: Schema.String, directory: Schema.String, exists: Schema.Boolean })
export type TrustLoadDirectory = typeof TrustLoadDirectory.Type

/** What a trusted project would load. Paths are absolute; `.maocode` files are relative to it. */
export const TrustLoads = Schema.Struct({
  config: Schema.NullOr(TrustConfigFile),
  files: Schema.Array(Schema.String),
  plugins: Schema.Array(Schema.String),
  directories: Schema.Array(TrustLoadDirectory),
  /** Claude Code / Codex files in the project that declare hooks (`.claude/settings*.json`, `.codex/hooks.json`). */
  hooks: Schema.Array(Schema.String),
})
export type TrustLoads = typeof TrustLoads.Type

export const TrustReport = Schema.Struct({
  /** Canonical (real) path: the trust store is keyed by it. */
  project: Schema.String,
  status: TrustLevel,
  source: TrustSource,
  /** Content hash of the project config, hooks and plugin file list. */
  fingerprint: Schema.String,
  /** The fingerprint a human granted, when there is a grant for this project. */
  trustedFingerprint: Schema.NullOr(Schema.String),
  reaskOnChange: Schema.Boolean,
  loads: TrustLoads,
  /** What to do about an untrusted or changed project; `null` when nothing needs doing. */
  hint: Schema.NullOr(Schema.String),
})
export type TrustReport = typeof TrustReport.Type

/** The trust slice of `runtime.info`. */
export const TrustInfo = Schema.Struct({
  project: Schema.String,
  status: TrustLevel,
  source: TrustSource,
  fingerprint: Schema.String,
  hint: Schema.NullOr(Schema.String),
})
export type TrustInfo = typeof TrustInfo.Type

export class TrustError extends Schema.TaggedError<TrustError>()('TrustError', {
  reason: Schema.String,
  hint: Schema.String,
}) {}

/** What the runtime does when a grant or a revoke lands in the process: load or unload the project sources. */
export interface TrustChange {
  readonly report: TrustReport
  readonly previous: TrustLevel | null
}

type TrustReaction = (change: TrustChange) => Effect.Effect<void>

export interface TrustStoreShape {
  /** `trusted | untrusted | changed` for a project path, with what would load. Read-only. */
  readonly status: (project: string) => Effect.Effect<TrustReport, TrustError>
  /** Records a human grant pinned to the current fingerprint. */
  readonly grant: (input: { readonly project: string; readonly confirm: boolean }) => Effect.Effect<TrustReport, TrustError>
  /** Forgets the grant for a project. */
  readonly revoke: (input: { readonly project: string }) => Effect.Effect<TrustReport, TrustError>
  /** Installed once by the runtime, so a grant applies to the plugin host without a restart. */
  readonly setReaction: (reaction: TrustReaction) => Effect.Effect<void>
  /** Replaces `trust.default` / `trust.reaskOnChange` when the installation config changes; the next `status` uses them. */
  readonly setPolicy: (policy: TrustPolicy) => Effect.Effect<void>
}

export class TrustStore extends Context.Service<TrustStore, TrustStoreShape>()('maocode/runtime/TrustStore') {}

export const TrustStatusInput = Schema.Struct({
  /** The project directory; defaults to the runtime's project. */
  project: Schema.optionalKey(Schema.String),
})

export const TrustGrantInput = Schema.Struct({
  project: Schema.optionalKey(Schema.String),
  /** Must be true: trusting a project makes its plugins and hooks run. */
  confirm: Schema.Boolean,
})

export const TrustRevokeInput = Schema.Struct({
  project: Schema.optionalKey(Schema.String),
  /** Must be true: revoking unloads the project's plugins and hooks from the running runtime. */
  confirm: Schema.Literal(true),
})

export const trustStatus = defineOperation({
  id: 'trust.status',
  kind: 'query',
  description:
    'Reports whether a project directory is trusted, untrusted or changed since it was trusted, and what would load from its .maocode/ (config keys, plugin files, plugin directories). Read-only.',
  input: TrustStatusInput,
  output: TrustReport,
  error: TrustError,
})

export const trustGrant = defineOperation({
  id: 'trust.grant',
  kind: 'mutation',
  description:
    'Trusts a project directory so its .maocode/ config, plugins and hooks load, pinned to a content fingerprint. Runs only when the user asked: needs an explicit `confirm: true` and only a human participant may grant. Takes effect in this runtime without a restart: its plugins, profiles and config keys are re-applied on the new generation.',
  input: TrustGrantInput,
  output: TrustReport,
  error: TrustError,
})

export const trustRevoke = defineOperation({
  id: 'trust.revoke',
  kind: 'mutation',
  description:
    'Forgets a project directory’s trust grant, so its .maocode/ no longer loads; the running runtime drops its project plugins. Runs only when the user asked: needs an explicit `confirm: true`; `trust.grant` reverses it. Trust granted by `trust.default: "trusted"` or MAOCODE_TRUST_ALL keeps applying.',
  input: TrustRevokeInput,
  output: TrustReport,
  error: TrustError,
})

/** The installation settings that decide whether a project may load before a grant. */
export interface TrustPolicy {
  readonly default: 'ask' | 'trusted'
  readonly reaskOnChange: boolean
}

const StoredGrant = Schema.Struct({ fingerprint: Schema.String, grantedAt: Schema.Number, grantedBy: Schema.String })

const TrustFile = Schema.fromJsonString(Schema.Struct({ version: Schema.Literal(1), projects: Schema.Record(Schema.String, StoredGrant) }))

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

/** The part of a project config trust needs before the file may be decoded as the real config. */
const ProjectHints = Schema.Struct({
  plugins: Schema.optionalKey(Schema.Struct({ directories: Schema.optionalKey(Schema.Array(Schema.String)) })),
})

/** A file whose `hooks` key holds at least one event: it can run commands once its hooks are approved. */
const HooksDeclared = Schema.Struct({ hooks: Schema.Record(Schema.String, Schema.Unknown) })

/** The Claude Code and Codex files external hooks read from a project. */
const hookFiles = ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json'] as const

const isPluginDirectoryEntry = (name: string) => name.endsWith('.plugin.ts') && !name.startsWith('.')

/** Reads the grant store; an unreadable or corrupt file trusts nobody and says how to fix it. */
const emptyStore: Readonly<Record<string, typeof StoredGrant.Type>> = {}

const readStore = (options: { readonly fs: FileSystem.FileSystem; readonly file: string }) =>
  Effect.gen(function* () {
    if (!(yield* options.fs.exists(options.file))) return emptyStore
    const text = yield* options.fs.readFileString(options.file)
    const decoded = yield* Effect.result(Schema.decodeUnknownEffect(TrustFile)(text))
    if (decoded._tag === 'Failure') {
      yield* Effect.logWarning(
        `${options.file} is unreadable (${decoded.failure.message}), so no project is trusted. Fix or remove it; trusting a project again rewrites it.`,
      )
      return emptyStore
    }
    return decoded.success.projects
  })

const writeStore = (options: {
  readonly fs: FileSystem.FileSystem
  readonly file: string
  readonly home: string
  readonly projects: Readonly<Record<string, typeof StoredGrant.Type>>
}) =>
  Effect.gen(function* () {
    const json = yield* Schema.encodeEffect(TrustFile)({ version: 1, projects: options.projects })
    yield* options.fs.makeDirectory(options.home, { recursive: true })
    yield* options.fs.writeFileString(`${options.file}.tmp`, json)
    yield* options.fs.rename(`${options.file}.tmp`, options.file)
  })

/**
 * The trust store of one installation. Keyed by canonical project path; each grant pins a fingerprint of the project
 * config, the `.maocode/` files (hooks and plugins included) and the plugin files of the directories the config declares.
 */
export const makeProjectTrust = Effect.fn('project trust store')(function* (options: { readonly home: string; readonly policy: TrustPolicy }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const storeFile = path.join(options.home, 'trust.json')
  const reaction = yield* Ref.make<Option.Option<TrustReaction>>(Option.none())
  const policy = yield* Ref.make(options.policy)
  const trustAll = yield* Config.option(Config.String('MAOCODE_TRUST_ALL')).pipe(
    Effect.map(Option.exists(value => value === '1' || value.toLowerCase() === 'true')),
  )
  const encoder = new TextEncoder()
  const hash = (text: string) => digest.digestHex(Digest.sha256, encoder.encode(text))

  const canonical = (project: string) =>
    Effect.gen(function* () {
      const resolved = path.resolve(project)
      if (!(yield* fs.exists(resolved)))
        return yield* new TrustError({
          reason: `project directory ${resolved} does not exist`,
          hint: 'Pass an existing directory, for example `mao trust --project /path/to/repo`.',
        })
      return yield* fs.realPath(resolved).pipe(
        Effect.mapError(
          error =>
            new TrustError({
              reason: `cannot resolve ${resolved}: ${error.message}`,
              hint: 'Check that the directory and its parents are readable.',
            }),
        ),
      )
    })

  /**
   * What a project would load, and the content hash that names it. The `.maocode/` walk includes hooks and plugin
   * files; plugin files in directories the config declares outside `.maocode/` are hashed too.
   */
  const inspect = (project: string) =>
    Effect.gen(function* () {
      const maocode = path.join(project, '.maocode')
      const configPath = path.join(maocode, 'config.json')
      const ownMaocode = !(yield* isInstallationHome({ home: options.home, project }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ))
      const configText = ownMaocode && (yield* fs.exists(configPath)) ? Option.some(yield* fs.readFileString(configPath)) : Option.none<string>()
      const parsed = Option.isSome(configText) ? yield* Effect.option(Schema.decodeUnknownEffect(JsonObject)(configText.value)) : Option.none()
      const hints = Option.isSome(parsed)
        ? yield* Effect.option(Schema.decodeUnknownEffect(ProjectHints)(parsed.value))
        : Option.none<typeof ProjectHints.Type>()
      const config: TrustConfigFile | null = Option.match(configText, {
        onNone: () => null,
        onSome: () => ({ path: configPath, keys: Option.match(parsed, { onNone: () => [], onSome: raw => Object.keys(raw) }) }),
      })

      const declared = Option.match(hints, {
        onNone: (): ReadonlyArray<string> => [],
        onSome: value => value.plugins?.directories ?? [],
      })
      const candidates = ownMaocode
        ? [
            { name: 'project', directory: path.join(maocode, 'plugins') },
            ...declared.map(directory => ({ name: PluginSourceName.of(path.resolve(project, directory)), directory: path.resolve(project, directory) })),
          ]
        : []
      const unique = candidates.filter((entry, index) => candidates.findIndex(other => other.directory === entry.directory) === index)
      const directories = yield* Effect.forEach(unique, entry => Effect.map(fs.exists(entry.directory), exists => ({ ...entry, exists })))

      const walk = ownMaocode && (yield* fs.exists(maocode)) ? yield* fs.readDirectory(maocode, { recursive: true }) : []
      const walked = yield* Effect.forEach(
        walk,
        entry =>
          Effect.map(Effect.option(fs.stat(path.join(maocode, entry))), info => ({
            relative: entry,
            absolute: path.join(maocode, entry),
            file: Option.exists(info, value => value.type === 'File'),
          })),
        { concurrency: 'unbounded' },
      )
      const files = walked.filter(entry => entry.file).sort((left, right) => left.relative.localeCompare(right.relative))
      const fileHashes = yield* Effect.forEach(files, file => Effect.map(fs.readFileString(file.absolute), text => ({ relative: file.relative, hash: text })), {
        concurrency: 'unbounded',
      })
      const hashedFiles = yield* Effect.forEach(fileHashes, entry => Effect.map(hash(entry.hash), value => ({ relative: entry.relative, hash: value })), {
        concurrency: 'unbounded',
      })

      const outside = directories.filter(entry => {
        const relative = path.relative(maocode, entry.directory)
        return entry.exists && !(relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)))
      })
      const listed = yield* Effect.forEach(
        outside,
        entry =>
          Effect.flatMap(fs.readDirectory(entry.directory), names =>
            Effect.forEach(
              names.filter(isPluginDirectoryEntry),
              name =>
                Effect.map(fs.readFileString(path.join(entry.directory, name)), text => ({
                  key: `plugin:${entry.directory}:${name}`,
                  absolute: path.join(entry.directory, name),
                  text,
                })),
              { concurrency: 'unbounded' },
            ),
          ),
        { concurrency: 'unbounded' },
      )
      const hookTexts = yield* Effect.forEach(
        hookFiles,
        relative =>
          Effect.gen(function* () {
            const absolute = path.join(project, relative)
            if (!(yield* fs.exists(absolute))) return []
            const text = yield* fs.readFileString(absolute)
            const declared = yield* Effect.option(Schema.decodeUnknownEffect(Schema.fromJsonString(HooksDeclared))(text))
            return Option.exists(declared, value => Object.keys(value.hooks).length > 0) ? [{ relative, absolute, text }] : []
          }),
        { concurrency: 'unbounded' },
      )
      const hookSources = hookTexts.flat()
      const hookHashes = yield* Effect.forEach(hookSources, entry => Effect.map(hash(entry.text), value => `hooks:${entry.relative}:${value}`))
      const external = listed.flat()
      const externalHashed = yield* Effect.forEach(external, entry => Effect.map(hash(entry.text), value => ({ key: entry.key, hash: value })), {
        concurrency: 'unbounded',
      })

      const parts = [
        'maocode-trust-v1',
        ...hashedFiles.map(entry => `file:${entry.relative}:${entry.hash}`),
        ...externalHashed.map(entry => `${entry.key}:${entry.hash}`),
        ...hookHashes,
      ]
      const loads: TrustLoads = {
        config,
        files: files.map(file => file.relative),
        plugins: [
          ...new Set([
            ...files.filter(file => isPluginDirectoryEntry(path.basename(file.relative))).map(file => file.absolute),
            ...external.map(entry => entry.absolute),
          ]),
        ].sort(),
        directories,
        hooks: hookSources.map(entry => entry.absolute),
      }
      return { fingerprint: yield* hash(parts.join('\n')), loads }
    })

  /** Maps filesystem and decode failures to the operation's own error, so every caller sees one type with a recovery hint. */
  const guarded = <A>(effect: Effect.Effect<A, PlatformError.PlatformError | Schema.SchemaError | TrustError>): Effect.Effect<A, TrustError> =>
    effect.pipe(
      Effect.catchTags({
        PlatformError: error =>
          Effect.fail(
            new TrustError({
              reason: `cannot read the project or the trust store: ${error.message}`,
              hint: 'Check that the project directory and MAOCODE_HOME are readable, and that MAOCODE_HOME is writable to grant trust.',
            }),
          ),
        SchemaError: error =>
          Effect.fail(
            new TrustError({
              reason: `the trust store is unreadable: ${error.message}`,
              hint: `Fix or remove ${storeFile}, then try again; trusting a project rewrites it.`,
            }),
          ),
      }),
    )

  const reactionOf = (change: TrustChange) =>
    Effect.gen(function* () {
      const installed = yield* Ref.get(reaction)
      if (Option.isNone(installed)) return
      yield* installed
        .value(change)
        .pipe(
          Effect.catchCause(cause =>
            Effect.logWarning(
              `project trust changed but the runtime could not apply it (${Cause.pretty(cause)}). Restart the runtime to load or drop .maocode/ sources.`,
            ),
          ),
        )
    })

  const statusOf = (project: string) =>
    Effect.gen(function* () {
      const current = yield* Ref.get(policy)
      const inspected = yield* inspect(project)
      const projects = yield* readStore({ fs, file: storeFile })
      const stored = Option.fromNullishOr(projects[project])
      const trustedFingerprint = Option.match(stored, { onNone: () => null, onSome: grant => grant.fingerprint })
      const empty = inspected.loads.files.length === 0 && inspected.loads.plugins.length === 0 && inspected.loads.hooks.length === 0
      const status: TrustLevel = trustAll
        ? 'trusted'
        : current.default === 'trusted'
          ? 'trusted'
          : empty
            ? 'trusted'
            : Option.isNone(stored)
              ? 'untrusted'
              : current.reaskOnChange && stored.value.fingerprint !== inspected.fingerprint
                ? 'changed'
                : 'trusted'
      const source: TrustSource = trustAll
        ? 'environment'
        : current.default === 'trusted'
          ? 'default'
          : empty
            ? 'nothing-to-load'
            : status === 'untrusted'
              ? 'none'
              : 'store'
      const hint =
        status === 'untrusted'
          ? 'Run `mao trust` to load .maocode/ from this project.'
          : status === 'changed'
            ? 'This project’s .maocode/ changed since you trusted it. Run `mao trust` to review it and trust it again.'
            : null
      return {
        project,
        status,
        source,
        fingerprint: inspected.fingerprint,
        trustedFingerprint,
        reaskOnChange: current.reaskOnChange,
        loads: inspected.loads,
        hint,
      } satisfies TrustReport
    })

  const status = (project: string) =>
    guarded(
      Effect.gen(function* () {
        const canonicalProject = yield* canonical(project)
        return yield* statusOf(canonicalProject)
      }),
    )

  const grant = (input: { readonly project: string; readonly confirm: boolean }) =>
    guarded(
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        if (invocation.participant.kind !== 'human')
          return yield* new TrustError({
            reason: `only a human can grant project trust; ${invocation.participant.kind} "${invocation.participant.id}" cannot`,
            hint: 'Ask the user to run `mao trust` in the project directory, or to call trust.grant as a human participant.',
          })
        if (input.confirm !== true)
          return yield* new TrustError({
            reason: 'trust.grant needs an explicit confirm: true',
            hint: 'Read what would load with `mao trust status`, then run `mao trust` (or pass confirm: true) to load .maocode/ from this project.',
          })
        const project = yield* canonical(input.project)
        const before = yield* statusOf(project)
        const projects = yield* readStore({ fs, file: storeFile })
        yield* writeStore({
          fs,
          file: storeFile,
          home: options.home,
          projects: {
            ...projects,
            [project]: { fingerprint: before.fingerprint, grantedAt: yield* Clock.currentTimeMillis, grantedBy: invocation.participant.id },
          },
        })
        const report = yield* statusOf(project)
        yield* reactionOf({ report, previous: before.status })
        return report
      }),
    )

  const revoke = (input: { readonly project: string }) =>
    guarded(
      Effect.gen(function* () {
        const project = yield* canonical(input.project)
        const before = yield* statusOf(project)
        const projects = yield* readStore({ fs, file: storeFile })
        yield* writeStore({
          fs,
          file: storeFile,
          home: options.home,
          projects: Object.fromEntries(Object.entries(projects).filter(([key]) => key !== project)),
        })
        const report = yield* statusOf(project)
        yield* reactionOf({ report, previous: before.status })
        return report
      }),
    )

  return {
    status,
    grant,
    revoke,
    setReaction: (next: TrustReaction) => Ref.set(reaction, Option.some(next)),
    setPolicy: (next: TrustPolicy) => Ref.set(policy, next),
  } satisfies TrustStoreShape
})
