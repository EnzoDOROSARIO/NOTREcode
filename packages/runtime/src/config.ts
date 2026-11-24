import { localParticipant, type Participant } from '@maocode/kernel'
import { Config, Context, Effect, FileSystem, Option, Path, Schema } from 'effect'

/**
 * Strictest first: a project file may move the mode towards `ask`, never away from it. `full-access` is the
 * harness-wide "never ask" mode (tools, processes, code mode, MCP callers' writes); `full-auto` is its older name and
 * means the same.
 */
export const approvalModes = ['ask', 'auto-edit', 'full-auto', 'full-access'] as const
export const ApprovalMode = Schema.Literals(approvalModes)
export type ApprovalMode = typeof ApprovalMode.Type

export class ApprovalModes {
  /** Whether a mode lets every guarded call through unasked: `full-access`, or its alias `full-auto`. */
  static readonly isFullAccess = (mode: string) => mode === 'full-access' || mode === 'full-auto'
}

export const PluginLoad = Schema.Literals(['watch', 'once', 'off'])
export type PluginLoad = typeof PluginLoad.Type

/** `secret:ALIAS`: a reference resolved by `Secrets` on the server side. The value never appears in config. */
export const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[A-Za-z0-9_]+$/, { message: 'expected a secret reference such as "secret:CLI_TOKEN" (letters, digits, underscores)' }),
)

export const participantKinds = ['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker'] as const

/** The identity local calls run as: who a thread, message or memory note is attributed to without a transport token. */
export const ConfiguredParticipant: Schema.Codec<Participant> = Schema.Struct({ id: Schema.NonEmptyString, kind: Schema.Literals(participantKinds) })

export const TokenParticipant: Schema.Codec<Participant> = ConfiguredParticipant

const ScopeChain = Schema.Struct({
  installation: Schema.optionalKey(Schema.String),
  org: Schema.optionalKey(Schema.String),
  user: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  thread: Schema.optionalKey(Schema.String),
})

export const ServerToken = Schema.Struct({ token: SecretRef, participant: TokenParticipant, scope: Schema.optionalKey(ScopeChain) })
export type ServerToken = typeof ServerToken.Type

const BuiltinSettings = Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean), config: Schema.optionalKey(Schema.Json) })
export type BuiltinSettings = typeof BuiltinSettings.Type

const Probation = Schema.Struct({
  windowSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
  maxDefects: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
})

const ProjectPlugins = Schema.Struct({
  directories: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  load: Schema.optionalKey(PluginLoad),
  builtin: Schema.optionalKey(Schema.Record(Schema.String, BuiltinSettings)),
  /** Plugins installed with `plugins.install` (content under `<home>/plugins/<id>/`): `enabled` and `config` per id. */
  installed: Schema.optionalKey(Schema.Record(Schema.String, BuiltinSettings)),
})

const Listen = Schema.Struct({
  host: Schema.optionalKey(Schema.NonEmptyString),
  port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }))),
})

/** `fleet` in the installation file: host the coordinator in the server profile, and how workers reach it. */
export const FleetSettings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  listen: Schema.optionalKey(Listen),
  /** A worker silent this long loses its lease. Default 10 s. */
  leaseTtlMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 50, maximum: 3_600_000 }))),
  /** How often workers heartbeat. Default 1 s; keep it well under the lease. */
  heartbeatMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 600_000 }))),
})
export type FleetSettings = typeof FleetSettings.Type

/** `federation` in the installation file: publish this installation's identity and peer-facing HTTP app. */
export const FederationSettings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  /** The URL peers reach this installation at. Default `http://<server.host>:<server.port>`; required when that is not reachable. */
  publicUrl: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^https?:\/\/[^\s]+$/))),
})
export type FederationSettings = typeof FederationSettings.Type

/** `.maocode/config.json` in a project: settings a repository may carry. */
export const ProjectConfigFile = Schema.Struct({
  plugins: Schema.optionalKey(ProjectPlugins),
  approvals: Schema.optionalKey(Schema.Struct({ mode: Schema.optionalKey(ApprovalMode) })),
})
export type ProjectConfigFile = typeof ProjectConfigFile.Type

/** `trust` in the installation file: whether a project's `.maocode/` loads before a human grant. */
export const TrustSettings = Schema.Struct({
  /** `ask` (default) waits for `trust.grant`; `trusted` loads every project's `.maocode/` without asking. */
  default: Schema.optionalKey(Schema.Literals(['ask', 'trusted'])),
  /** Ask again when the project's config, hooks or plugin files changed. Default true. */
  reaskOnChange: Schema.optionalKey(Schema.Boolean),
})
export type TrustSettings = typeof TrustSettings.Type

/** `<home>/config.json`: everything a project file may set, plus the settings only the installation owner may set. */
export const InstallationConfigFile = Schema.Struct({
  ...ProjectConfigFile.fields,
  participant: Schema.optionalKey(ConfiguredParticipant),
  trust: Schema.optionalKey(TrustSettings),
  fleet: Schema.optionalKey(FleetSettings),
  federation: Schema.optionalKey(FederationSettings),
  plugins: Schema.optionalKey(Schema.Struct({ ...ProjectPlugins.fields, probation: Schema.optionalKey(Schema.NullOr(Probation)) })),
  dataDir: Schema.optionalKey(Schema.NonEmptyString),
  sqlite: Schema.optionalKey(Schema.NonEmptyString),
  server: Schema.optionalKey(
    Schema.Struct({
      host: Schema.optionalKey(Schema.NonEmptyString),
      port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }))),
      tokens: Schema.optionalKey(Schema.Array(ServerToken)),
      expose: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    }),
  ),
  secrets: Schema.optionalKey(Schema.Record(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/)), Schema.NonEmptyString)),
})
export type InstallationConfigFile = typeof InstallationConfigFile.Type

/** Keys a project file may not set: they decide who the installation is, where data lives, who may connect, and where credentials come from. */
const installationOnly = ['participant', 'dataDir', 'sqlite', 'server', 'secrets', 'fleet', 'federation', 'trust'] as const

export const PluginSourceConfig = Schema.Struct({ name: Schema.String, directory: Schema.String })

/** The effective configuration: both files merged, defaults filled, paths absolute. */
export const MaocodeConfig = Schema.Struct({
  home: Schema.String,
  project: Schema.NullOr(Schema.String),
  /** The identity local calls run as; server calls take their participant from the token that authenticated them. */
  participant: ConfiguredParticipant,
  dataDir: Schema.String,
  sqlite: Schema.String,
  plugins: Schema.Struct({
    load: PluginLoad,
    sources: Schema.Array(PluginSourceConfig),
    historyDirectory: Schema.String,
    probation: Schema.NullOr(Probation),
    builtin: Schema.Record(Schema.String, BuiltinSettings),
    installed: Schema.Record(Schema.String, BuiltinSettings),
  }),
  server: Schema.Struct({ host: Schema.String, port: Schema.Int, tokens: Schema.Array(ServerToken), expose: Schema.Array(Schema.String) }),
  fleet: Schema.Struct({
    enabled: Schema.Boolean,
    listen: Schema.Struct({ host: Schema.String, port: Schema.Int }),
    leaseTtlMs: Schema.Int,
    heartbeatMs: Schema.Int,
  }),
  federation: Schema.Struct({ enabled: Schema.Boolean, publicUrl: Schema.NullOr(Schema.String) }),
  trust: Schema.Struct({ default: Schema.Literals(['ask', 'trusted']), reaskOnChange: Schema.Boolean }),
  approvals: Schema.Struct({ mode: ApprovalMode }),
  secrets: Schema.Record(Schema.String, Schema.String),
})
export type MaocodeConfig = typeof MaocodeConfig.Type

/** The effective configuration, for plugin setups and entry points. */
export class RuntimeConfig extends Context.Service<RuntimeConfig, MaocodeConfig>()('maocode/runtime/RuntimeConfig') {}

export class InvalidConfig extends Schema.TaggedError<InvalidConfig>()('InvalidConfig', {
  file: Schema.NullOr(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

export const invalidConfig = (options: { readonly file: string | null; readonly problem: string; readonly hint: string }) =>
  new InvalidConfig({ file: options.file, hint: options.hint, message: `${options.file ?? 'configuration'}: ${options.problem}. ${options.hint}` })

/** Stands for the built-in default list in `server.expose`, so a config can add to it without copying it. */
export const defaultExposure = '@default'
export const defaultPort = 7340

const defaultProbation = { windowSeconds: 120, maxDefects: 3 }

const strictness = (mode: ApprovalMode) => (ApprovalModes.isFullAccess(mode) ? approvalModes.indexOf('full-auto') : approvalModes.indexOf(mode))

/** The source name of an extra plugin directory: stable, so the plugin history keeps its file keys across restarts. */
export class PluginSourceName {
  static readonly of = (directory: string) => `dir-${directory.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
}

/**
 * Merges the installation file and the project file. Pure, so the rules are testable on their own:
 *
 * 1. Scalars (`plugins.load`): the project wins.
 * 2. `plugins.builtin`: per plugin; the project's `enabled` wins, and its `config` replaces the installation's whole
 *    (plugin configs are never deep-merged, so a project cannot half-change one).
 * 3. `plugins.directories`: installation's, then project's; both default directories are always watched.
 * 4. `approvals.mode`: the stricter of the two, so a cloned repository cannot lower the owner's approvals.
 * 5. `participant`, `dataDir`, `sqlite`, `server`, `secrets`: installation only (a project file setting them is rejected).
 */
export const mergeConfig = (options: {
  readonly home: string
  readonly project: string | null
  readonly installation: InstallationConfigFile
  readonly projectFile: ProjectConfigFile
  readonly join: (...segments: ReadonlyArray<string>) => string
  readonly resolve: (base: string, target: string) => string
}): MaocodeConfig => {
  const installation = options.installation
  const project = options.projectFile
  const dataDir = options.resolve(options.home, installation.dataDir ?? 'data')
  const root = options.project
  const perPlugin = (key: 'builtin' | 'installed') => {
    const ids = new Set([...Object.keys(installation.plugins?.[key] ?? {}), ...Object.keys(project.plugins?.[key] ?? {})])
    return Object.fromEntries([...ids].map(id => [id, { ...installation.plugins?.[key]?.[id], ...project.plugins?.[key]?.[id] }]))
  }
  const installed = perPlugin('installed')
  const extra = (base: string, list: ReadonlyArray<string> | undefined) =>
    (list ?? []).map(directory => options.resolve(base, directory)).map(directory => ({ name: PluginSourceName.of(directory), directory }))
  const directories = [
    { name: 'installation', directory: options.join(options.home, 'plugins') },
    ...(root === null ? [] : [{ name: 'project', directory: options.join(root, '.maocode', 'plugins') }]),
    ...extra(options.home, installation.plugins?.directories),
    ...(root === null ? [] : extra(root, project.plugins?.directories)),
    ...Object.entries(installed)
      .filter(([, settings]) => settings.enabled !== false)
      .map(([id]) => ({ name: `installed-${id}`, directory: options.join(options.home, 'plugins', id) })),
  ]
  const sources = directories.filter((entry, index) => directories.findIndex(other => other.directory === entry.directory) === index)
  // Keys are optional, never `undefined`: a key the project sets replaces the installation's, an absent one keeps it.
  const builtin = perPlugin('builtin')
  const installationMode = installation.approvals?.mode ?? 'ask'
  const projectMode = project.approvals?.mode ?? installationMode
  return {
    home: options.home,
    project: options.project,
    participant: installation.participant ?? localParticipant,
    dataDir,
    sqlite: options.resolve(dataDir, installation.sqlite ?? 'maocode.sqlite'),
    plugins: {
      load: project.plugins?.load ?? installation.plugins?.load ?? 'watch',
      sources,
      historyDirectory: options.join(dataDir, 'plugin-history'),
      probation: installation.plugins?.probation === undefined ? defaultProbation : installation.plugins.probation,
      builtin,
      installed,
    },
    server: {
      host: installation.server?.host ?? '127.0.0.1',
      port: installation.server?.port ?? defaultPort,
      tokens: installation.server?.tokens ?? [],
      expose: installation.server?.expose ?? [defaultExposure],
    },
    fleet: {
      enabled: installation.fleet?.enabled ?? false,
      listen: { host: installation.fleet?.listen?.host ?? '127.0.0.1', port: installation.fleet?.listen?.port ?? 0 },
      leaseTtlMs: installation.fleet?.leaseTtlMs ?? 10_000,
      heartbeatMs: installation.fleet?.heartbeatMs ?? 1_000,
    },
    federation: { enabled: installation.federation?.enabled ?? false, publicUrl: installation.federation?.publicUrl ?? null },
    trust: { default: installation.trust?.default ?? 'ask', reaskOnChange: installation.trust?.reaskOnChange ?? true },
    approvals: { mode: strictness(projectMode) < strictness(installationMode) ? projectMode : installationMode },
    secrets: { ...installation.secrets },
  }
}

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

const readFile = <S extends Schema.Codec<unknown, unknown>>(options: {
  readonly file: string
  readonly schema: S
  readonly forbidden: ReadonlyArray<string>
  readonly hint: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(options.file))) return Option.none<S['Type']>()
    const text = yield* fs.readFileString(options.file)
    const raw = yield* Schema.decodeUnknownEffect(JsonObject)(text).pipe(
      Effect.mapError(error =>
        invalidConfig({
          file: options.file,
          problem: `not a JSON object (${error.message})`,
          hint: 'Fix the JSON syntax, or move the file away to start from defaults.',
        }),
      ),
    )
    const misplaced = options.forbidden.filter(key => key in raw)
    if (misplaced.length > 0)
      return yield* invalidConfig({ file: options.file, problem: `${misplaced.join(', ')} cannot be set by a project`, hint: options.hint })
    const decoded = yield* Schema.decodeUnknownEffect(options.schema)(raw, { onExcessProperty: 'error', errors: 'all' }).pipe(
      Effect.mapError(error =>
        invalidConfig({ file: options.file, problem: error.message, hint: 'Fix or remove the reported keys; the runtime README lists every setting.' }),
      ),
    )
    return Option.some(decoded)
  })

/** Where this process keeps its installation data and which project it acts on. The home is `MAOCODE_HOME`, else `$HOME/.maocode`. */
export const runtimePaths = Effect.fn('runtime paths')(function* (options: { readonly project?: string | null | undefined } = {}) {
  const path = yield* Path.Path
  const explicit = yield* Config.option(Config.String('MAOCODE_HOME'))
  const userHome = yield* Config.option(Config.String('HOME'))
  const home = Option.isSome(explicit)
    ? path.resolve(explicit.value)
    : Option.isSome(userHome)
      ? path.join(userHome.value, '.maocode')
      : yield* invalidConfig({
          file: null,
          problem: 'neither MAOCODE_HOME nor HOME is set',
          hint: 'Set MAOCODE_HOME to the directory maocode should keep its data in.',
        })
  return { home, project: options.project === null ? null : path.resolve(options.project ?? '.') }
})

/**
 * Decodes `<home>/config.json` once. The runtime reads it before deciding whether the project file may load, so it can
 * pass the decoded value to `loadConfig` instead of reading the file twice.
 */
export const loadInstallation = Effect.fn('runtime installation config')(function* (options: { readonly home: string }) {
  const path = yield* Path.Path
  const file = path.join(options.home, 'config.json')
  const decoded = yield* readFile({ file, schema: InstallationConfigFile, forbidden: [], hint: '' })
  return { file, value: Option.getOrElse(decoded, (): InstallationConfigFile => ({})) }
})

/**
 * Reads `<home>/config.json` and `<project>/.maocode/config.json`, decodes each once and merges them (`mergeConfig`).
 * A missing file means defaults. `includeProject: false` never reads the project file (its `.maocode/` is untrusted); the
 * resulting config still names the project, but carries installation settings only.
 */
export const loadConfig = Effect.fn('runtime config load')(function* (
  options: {
    readonly project?: string | null | undefined
    /** A preloaded installation file: the runtime decodes it once to resolve project trust before `.maocode/` may load. */
    readonly installation?: { readonly file: string; readonly value: InstallationConfigFile }
    /** Default true. False skips the project file entirely. */
    readonly includeProject?: boolean
  } = {},
) {
  const path = yield* Path.Path
  const paths = yield* runtimePaths({ project: options.project })
  const loaded = options.installation ?? (yield* loadInstallation({ home: paths.home }))
  const installationFile = loaded.file
  const installation = Option.some(loaded.value)
  const includeProject = options.includeProject ?? true
  const projectFile =
    paths.project === null || !includeProject
      ? Option.none<ProjectConfigFile>()
      : yield* readFile({
          file: path.join(paths.project, '.maocode', 'config.json'),
          schema: ProjectConfigFile,
          forbidden: installationOnly,
          hint: `Move them to ${installationFile}: where data lives, who may connect and where secrets come from belong to the installation owner.`,
        })
  const merged = {
    ...mergeConfig({
      home: paths.home,
      project: includeProject ? paths.project : null,
      installation: Option.getOrElse(installation, () => ({})),
      projectFile: Option.getOrElse(projectFile, () => ({})),
      join: (...segments) => path.join(...segments),
      resolve: (base, target) => path.resolve(base, target),
    }),
    project: paths.project,
  }
  // Peers reach a federated installation by the URL in its host records: a moving port would make every record wrong.
  if (
    merged.federation.enabled &&
    merged.federation.publicUrl === null &&
    (merged.server.port === 0 || merged.server.host === '0.0.0.0' || merged.server.host === '::')
  )
    return yield* invalidConfig({
      file: installationFile,
      problem: `federation.enabled needs a fixed, reachable address, but server is ${merged.server.host}:${merged.server.port}`,
      hint: 'Set server.port to the fixed port the transport binds, or federation.publicUrl to the URL peers reach this installation at.',
    })
  return merged
})
