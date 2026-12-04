import { Schema } from 'effect'

/**
 * How a running runtime takes a changed setting. `live`: the next generation (or the next call) uses it, nothing drops.
 * `reconnect`: applied live, but clients or workers attached to the old address reconnect (the server rebinds, the
 * fleet coordinator moves). `restart`: kept until the process restarts; `runtime.info.pendingRestart` names it.
 */
export const SettingApply = Schema.Literals(['live', 'reconnect', 'restart'])
export type SettingApply = typeof SettingApply.Type

export interface RuntimeSetting {
  readonly apply: SettingApply
  /** Why a `restart` setting cannot change in a running process, and what to do about it. */
  readonly restart?: { readonly reason: string; readonly hint: string }
  /** The setting may also be set per thread (`config.set --thread`); `config.resolve { threadId }` reads that layer first. */
  readonly thread?: boolean
}

const live: RuntimeSetting = { apply: 'live' }
const reconnect: RuntimeSetting = { apply: 'reconnect' }

/**
 * Every runtime key and how a running process applies it. Few are `restart`, each with its reason: the storage they
 * name is open for the life of the process, or entry points captured them before the first generation.
 */
interface RuntimeSettingTable {
  readonly [key: string]: RuntimeSetting
}

export const runtimeSettings: RuntimeSettingTable = {
  'plugins.load': {
    apply: 'restart',
    restart: {
      reason: 'the plugin host is created (or never imported) when the process starts',
      hint: 'Restart `mao serve` or the web app; one-shot `mao` commands read it every time.',
    },
  },
  'plugins.directories': live,
  'plugins.imports': {
    apply: 'restart',
    restart: {
      reason: 'the plugin host picks its module loader when it starts, and a Vite server cannot appear mid-run',
      hint: "Restart `mao serve` or the web app; one-shot `mao` commands read it every time. Set it back to 'file' to drop Vite.",
    },
  },
  'plugins.probation': {
    apply: 'restart',
    restart: { reason: 'the plugin host fixes its probation window when it starts', hint: 'Restart the process to change the window or turn probation off.' },
  },
  'plugins.isolationNetwork': {
    apply: 'restart',
    restart: {
      reason: 'the plugin host resolves the network-deny wrapper once, when it starts its first isolated plugin',
      hint: 'Restart `mao serve` or the web app; one-shot `mao` commands read it every time.',
    },
  },
  'approvals.mode': { apply: 'live', thread: true },
  // Read by bare `mao` each time it starts.
  'cli.defaultInterface': live,
  // Read before any `mao` parses its words, so the next command line uses it.
  'cli.barePrompt': live,
  // Read by the thin entry points each time they start: `off` stays in-process, `attach` joins, `auto` starts on demand.
  'cli.sharedServer': live,
  'cli.sharedServerIdleMinutes': {
    apply: 'restart',
    restart: { reason: 'the shared server read it when it started', hint: 'Run `mao server restart`.' },
  },
  'cli.sharedServerProjectIdleMinutes': {
    apply: 'restart',
    restart: { reason: 'the shared server read it when it started', hint: 'Run `mao server restart`.' },
  },
  'cli.sharedServerMaxProjects': {
    apply: 'restart',
    restart: { reason: 'the shared server read it when it started', hint: 'Run `mao server restart`.' },
  },
  // Read by every `mao` invocation before it parses, so the next command line uses the letters it names.
  'cli.shortcuts': live,
  // Read by `mao tui` each time it starts.
  'tui.mouse': live,
  // Read by `mao assist` each time it mints a line, so a mirror applies on the next run.
  'assist.releaseBaseUrl': live,
  // The user profile layer (`mao profiles use`): the next generation loads with the newly selected profile.
  'profile.default': live,
  'profile.projects': live,
  participant: {
    apply: 'restart',
    restart: {
      reason: 'entry points stamp the local identity on the calls they make from the moment they start',
      hint: 'Restart `mao serve` or the web app; one-shot `mao` commands use the new identity at once.',
    },
  },
  'trust.default': live,
  'trust.reaskOnChange': live,
  'server.host': reconnect,
  'server.port': reconnect,
  'server.tokens': live,
  'server.expose': live,
  'fleet.enabled': reconnect,
  'fleet.listen': reconnect,
  'fleet.leaseTtlMs': reconnect,
  'fleet.heartbeatMs': reconnect,
  // The three below reach the hosted plugin (`profiles.ts`), which a change rebuilds like the rest of `fleet.*`.
  'fleet.commandTimeoutMs': reconnect,
  'fleet.testCommand': reconnect,
  'fleet.minFreeDiskMb': reconnect,
  'federation.enabled': live,
  'federation.publicUrl': live,
  'federation.redaction': live,
  dataDir: {
    apply: 'restart',
    restart: {
      reason: 'the SQLite connection, plugin history and thread settings live under it for the life of the process',
      hint: 'Stop the process, move the data directory if you want to keep it, then start again.',
    },
  },
  sqlite: {
    apply: 'restart',
    restart: {
      reason: 'the database file is opened once and shared by every generation',
      hint: 'Stop the process, move the file if you want to keep it, then start again.',
    },
  },
  storage: {
    apply: 'restart',
    restart: {
      reason: 'the database connection is opened once, with its sync mode, and shared by every generation',
      hint: 'Restart `mao serve` or the web app; one-shot `mao` commands use it at once.',
    },
  },
  secrets: live,
  planCacheCapacity: {
    apply: 'restart',
    restart: {
      reason: 'the kernel sizes every generation’s plan cache from the value it was created with',
      hint: 'Restart `mao serve` or the web app; one-shot `mao` commands use it at once.',
    },
  },
}

const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))

/**
 * What a setting's `maocode/deprecated` annotation says: when it started being deprecated, what replaces it, and why.
 * The value still resolves; the diff lists it as stale so the user moves it.
 */
export const SettingDeprecation = Schema.Struct({
  since: IsoDate,
  replacement: Schema.optionalKey(Schema.String),
  reason: Schema.String,
})
export type SettingDeprecation = typeof SettingDeprecation.Type

/**
 * The annotation key a Schema field carries to deprecate a setting. `Schema.toJsonSchemaDocument` drops unknown
 * annotations, so the registry reads it from the Schema AST, not from the JSON Schema it generates.
 */
export const settingDeprecationKey = 'maocode/deprecated'

/** `Schema.Int.annotate(deprecatedSetting({ since: '2026-11-01', replacement: 'runs.leaseMillis', reason: '…' }))` */
export const deprecatedSetting = (deprecation: SettingDeprecation) => ({ [settingDeprecationKey]: deprecation })

/**
 * The annotation key a number setting names its unit with (`%`, `ms`, `px`): the settings form draws it inside the
 * field's end. JSON Schema has no unit keyword, so the registry keeps this one `x-` key when it generates a setting's
 * schema (`Schema.toJsonSchemaDocument`'s `includeAnnotationKey`).
 */
export const settingUnitKey = 'x-unit'

/** The runtime key a path in the effective config belongs to: `server.port` for `['server', 'port']`, `secrets` for `['secrets', 'X']`. */
export const runtimeSettingOf = (path: ReadonlyArray<string>): string | undefined => {
  for (let length = path.length; length > 0; length--) {
    const key = path.slice(0, length).join('.')
    if (key in runtimeSettings) return key
  }
  return undefined
}
