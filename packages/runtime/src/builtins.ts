import {
  ConfigStore,
  type FederationMount,
  type LiveConfig,
  PluginControl,
  RuntimeConfig,
  type TrustStore,
  type WebAppMount,
} from '@notrecode/runtime-contracts/services'
import { AlertRecipients, Budget } from '@notrecode/budgets/contracts'
import type { EventBus } from '@notrecode/events-bus'
import { BootTrace } from '@notrecode/kernel/boot-trace'
import { type Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
// Contracts only: the inbox plugin itself is imported lazily inside its built-in entry.
import { NotificationCategory, type NotificationChannel } from '@notrecode/inbox/contracts'
import { inAppChannel, routeNotification, type RouteOutcome } from '@notrecode/notification-routing/contracts'
import type { NotificationRecipient, RouteRequest } from '@notrecode/runtime-contracts/notifications'
import type { DecisionRing, UsageStore } from '@notrecode/observability'
import { Effect, type FileSystem, type Path, Duration, Option, Record, Redacted, Result, Schema } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'
import { distributionProfile, invalidConfig, type NotrecodeConfig, participantKinds } from './config.ts'
import { SecretReference } from '@notrecode/runtime-contracts/secret-reference'
import { resolveSetting } from './config-resolve.ts'
import { McpConfig } from './mcp-endpoint.ts'
import { type PluginManifest, requiredPlugins } from './manifest.ts'
import { ServerClientsOptions } from '@notrecode/server-clients/settings'
import type { ServerConnections } from '@notrecode/server-clients'
import { drainObserversOnClose } from './observers.ts'
import { Secrets } from './secrets.ts'
import { TriggersRuntime } from './triggers-builtin.ts'
import { reviewsBuiltin } from './reviews-builtin.ts'
import { carrierIrohBuiltin } from './carrier-iroh-builtin.ts'
import { carrierLanBuiltin } from './carrier-lan-builtin.ts'
import { relayBuiltin } from './relay-builtin.ts'
import { backlogBuiltin } from './backlog-builtin.ts'
import { collabBuiltins } from './collab-builtin.ts'
import { ContentRuntime } from './content-builtins.ts'
import { goalsBuiltin } from './goals-builtin.ts'
import { decideBuiltin } from './decide-builtin.ts'
import { plansBuiltin } from './plans-builtin.ts'
import { integrationQueueBuiltin } from './integration-queue-builtin.ts'
import { cacheBuiltin } from './cache-builtin.ts'
import { agentBrowserBuiltin } from './agent-browser-builtin.ts'
import { bestOfBuiltin } from './best-of-builtin.ts'
import { workflowsBuiltin } from './workflows-builtin.ts'
import { handoffBuiltin } from './handoff-builtin.ts'
import { advisorBuiltin } from './advisor-builtin.ts'
import { webToolsBuiltin } from './web-tools-builtin.ts'
import { artifactsBuiltin } from './artifacts-builtin.ts'
import { backupBuiltin } from './backup-builtin.ts'
import { doctorBuiltin } from './doctor-builtin.ts'
import { secretsBuiltin } from './secrets-builtin.ts'
import { secretStoresBuiltin } from './secret-stores-builtin.ts'
import { secretVaultsBuiltin } from './secret-vaults-builtin.ts'
import { prStewardBuiltin } from './pr-steward-builtin.ts'
import { poolsBuiltin } from './pools-builtin.ts'
import { discoveryBuiltin } from './discovery-builtin.ts'
import { membersBuiltin } from './members-builtin.ts'
import { RelayPortals } from '@notrecode/relay/config'
import { portalsBuiltin } from './portals-builtin.ts'
import { shareLinksBuiltin } from './share-links-builtin.ts'
import { teamBuiltin } from './team-builtin.ts'
import { chatBridgeBuiltin } from './chat-bridge-builtin.ts'
import { ParticipantsOptions } from '@notrecode/participants/settings'
import { PresenceOptions } from '@notrecode/presence/settings'
import { isBuiltinEnabled } from './builtin-enabled.ts'
import { pluginPackageRoot } from './package-root.ts'
import { compositionsBuiltin } from './compositions-builtin.ts'
import { externalHooksBuiltin } from './external-hooks-builtin.ts'
import { layoutBuiltin } from './layout-builtin.ts'
import { webBuiltin } from './web-builtin.ts'
import { webAppBuiltin } from './web-app-builtin.ts'
import { webAuthBuiltin } from './web-auth-builtin.ts'
import { osNotificationsBuiltin } from './os-notifications-builtin.ts'
import { resolveNotificationAudience } from './notification-audience.ts'
import { draftsBuiltin } from './drafts-builtin.ts'
import { invitesBuiltin } from './invites-builtin.ts'
import { spacesBuiltin } from './spaces-builtin.ts'
import { tuiBuiltin } from './tui-builtin.ts'
import { dshCompatBuiltin } from './dsh-compat-builtin.ts'
import { DshPortsRuntime } from './dsh-ports-builtins.ts'
import { healthBuiltin, tracingBuiltin } from './observability-builtin.ts'
import { selfImproveBuiltin } from './self-improve-builtin.ts'
import { agentPresetsBuiltin } from './agent-presets-builtin.ts'
import { activityBuiltin } from './activity-builtin.ts'
import { keepAwakeBuiltin } from './keep-awake-builtin.ts'
import { startersBuiltin } from './starters-builtin.ts'
import { leftoversBuiltin } from './leftovers-builtin.ts'
import { sideChatBuiltin } from './side-chat-builtin.ts'

/** What every generation's plugin setups may use. A built-in needing another root service adds it here and to the profile. */
export type RuntimeServices =
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path
  | UsageStore
  | DecisionRing
  | Secrets
  | RuntimeConfig
  | FederationMount
  | TrustStore
  | ChildProcessSpawner.ChildProcessSpawner
  | PluginControl
  | ConfigStore
  | LiveConfig
  | ServerConnections
  | WebAppMount
  | RelayPortals
  | EventBus

/** What a built-in says about itself beyond its id, description and config: requirements, capabilities, onboarding. */
export type BuiltinManifest = Omit<PluginManifest, 'id' | 'entry' | 'config'>

/** A built-in plugin as data: its config Schema is decoded once at boot, from `plugins.builtin.<id>.config`. */
export interface BuiltinPlugin {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  /** When `enabled` is unset, the entry also loads if its config asks for it (budgets: once a budget is defined). */
  readonly enabledWhen?: (config: Schema.Json) => boolean
  readonly resolve: (config: Schema.Json) => Effect.Effect<ReadonlyArray<Plugin<RuntimeServices>>, Schema.SchemaError | BuiltinNotInstalled>
  /** The config Schema `resolve` decodes, as data: the settings registry (`@notrecode/config`) reads its fields, defaults and descriptions. */
  readonly configSchema?: Schema.Codec<unknown, unknown>
  /** Requirements, capabilities and onboarding steps, read by the plugin manager (`plugins.info`, `onboarding.status`). */
  readonly manifest?: BuiltinManifest
  /**
   * Top-level config fields a thread may override (`config.set --thread`): the plugin reads them per call through
   * `config.resolve { key: '<id>.<field>', threadId }`. Every other field applies to the whole installation or project.
   */
  readonly threadSettings?: ReadonlyArray<string>
  /**
   * Top-level config fields that describe this machine rather than the person (a theme, paired servers, a device's
   * regions): a write that names no scope keeps them in the installation instead of the person's profile.
   */
  readonly machineSettings?: ReadonlyArray<string>
}

declare module '@notrecode/runtime-contracts/services' {
  interface PluginControlShape {
    /** Every built-in this runtime can load, enabled or not. */
    readonly catalog: ReadonlyArray<BuiltinPlugin>
  }
}

export { builtin } from './builtin.ts'
import { builtin, type BuiltinNotInstalled } from './builtin.ts'
import { settingSourceKey, settingUnitKey } from './settings.ts'
import { pluginBuiltinEntries } from './builtin-entries.gen.ts'
import { importIfInstalled } from './not-installed.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const NoConfig = Schema.Struct({})

const RunsConfig = Schema.Struct({
  /** How often `runs.watch` re-reads the journal for events another process wrote. Default 1000. */
  pollIntervalMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))).annotate({
    description: 'How often `runs.watch` re-reads the journal for events another process wrote. Default 1000.',
  }),
  /** How often the timer fiber looks for durable timers another process parked. Default 30000. */
  timerPollIntervalMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))).annotate({
    description: 'How often the timer fiber looks for durable timers another process parked. Default 30000.',
  }),
  /** How long a driving process owns a run without a heartbeat; recovery elsewhere waits this long after a crash. Default 15000. */
  leaseMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 3_600_000 }))).annotate({
    description: 'How long a driving process owns a run without a heartbeat; recovery elsewhere waits this long after a crash. Default 15000.',
  }),
  /** How often a driving process extends its lease. Keep it well under `leaseMillis`. Default 5000. */
  heartbeatMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))).annotate({
    description: 'How often a driving process extends its lease. Keep it well under `leaseMillis`. Default 5000.',
  }),
  /** How many restarts may redrive one run before recovery fails it. Default 3. */
  maxRedrives: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))).annotate({
    description: 'How many restarts may redrive one run before recovery fails it with the command that starts it again by hand. Default 3.',
  }),
  /**
   * Run records (`runs.record`, `runs.diffRecords`, the inputs `runs.replay` checks): the plugin set and each step's
   * inputs. Default true: measured +0.5 ms per step (337 → 836 µs, `node plugins/runs/bench/records.ts 200`, Apple M4,
   * load ≈ 68), against seconds per model call. False stores nothing and skips the hashing.
   */
  records: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "Run records (`runs.record`, `runs.diffRecords`, the inputs `runs.replay` checks): the plugin set and each step's inputs. Default true: measured +0.5 ms per step (337 → 836 µs, `node plugins/runs/bench/records.ts 200`, Apple M4, load ≈ 68), against seconds per model call. False stores nothing and skips the hashing.",
    default: true,
  }),
  /**
   * Daily `runs.prune` of settled runs older than `olderThanDays` (default 30), keeping the `keepLatest` newest
   * (default 0). Unset by default: no run is deleted unless asked, and no fiber runs.
   */
  retention: Schema.optionalKey(
    Schema.Struct({
      olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      keepLatest: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
  ).annotate({
    description:
      'Daily `runs.prune` of settled runs older than `olderThanDays` (default 30), keeping the `keepLatest` newest (default 0). Unset by default: no run is deleted unless asked, and no fiber runs.',
  }),
  /**
   * Warn in the inbox (health, once per `warnEveryDays`, default 7) when the journal holds more than `maxRuns` runs
   * (default 10 000) or `maxHeldMegabytes` of recorded prompts (default 512), measured every `checkEveryHours`
   * (default 24). On by default; `enabled: false` turns it off.
   */
  storageWarning: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      maxRuns: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
      maxHeldMegabytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
      checkEveryHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 * 30 }))),
      warnEveryDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))),
    }),
  ).annotate({
    description:
      'Warn in the inbox (health, once per `warnEveryDays`, default 7) when the journal holds more than `maxRuns` runs (default 10 000) or `maxHeldMegabytes` of recorded prompts (default 512), measured every `checkEveryHours` (default 24). On by default; `enabled: false` turns it off.',
  }),
})

const storageWarningOf = (warning: NonNullable<(typeof RunsConfig.Type)['storageWarning']>) =>
  warning.enabled === false
    ? (false as const)
    : {
        ...(warning.maxRuns === undefined ? {} : { maxRuns: warning.maxRuns }),
        ...(warning.maxHeldMegabytes === undefined ? {} : { maxHeldBytes: warning.maxHeldMegabytes * 1024 * 1024 }),
        ...(warning.checkEveryHours === undefined ? {} : { checkEvery: `${warning.checkEveryHours} hours` as const }),
        ...(warning.warnEveryDays === undefined ? {} : { warnEvery: `${warning.warnEveryDays} days` as const }),
      }

const runsOptionsOf = (config: typeof RunsConfig.Type) => {
  const options = {
    ...(config.pollIntervalMillis === undefined ? {} : { pollInterval: config.pollIntervalMillis }),
    ...(config.timerPollIntervalMillis === undefined ? {} : { timerPollInterval: config.timerPollIntervalMillis }),
    ...(config.leaseMillis === undefined ? {} : { lease: config.leaseMillis }),
    ...(config.heartbeatMillis === undefined ? {} : { heartbeat: config.heartbeatMillis }),
    ...(config.records === undefined ? {} : { records: config.records }),
    ...(config.retention === undefined ? {} : { retention: config.retention }),
    ...(config.storageWarning === undefined ? {} : { storageWarning: storageWarningOf(config.storageWarning) }),
  }
  // The redrive cap: unset leaves the engine's default (3) in place, so an installation that never chose pays nothing.
  return config.maxRedrives === undefined ? options : { ...options, maxRedrives: config.maxRedrives }
}

const BudgetsConfig = Schema.Struct({
  /** Budgets as config; `notre budgets set` stores more, and a stored budget shadows a config one with the same id. */
  budgets: Schema.optionalKey(Schema.Array(Budget)).annotate({
    description: 'Budgets as config; `notre budgets set` stores more, and a stored budget shadows a config one with the same id.',
  }),
  /** Operations the guard checks before they run. Default: models.invoke, agent.run, code.run, triggers.admit. */
  operations: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'Operations the guard checks before they run. Default: models.invoke, agent.run, code.run, triggers.admit.',
    [settingSourceKey]: { operation: 'operations.list', path: 'operations', id: 'id' },
  }),
  /** Output tokens a model call is estimated at when its request sets none. Default 4096. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))).annotate({
    description: 'Output tokens a model call is estimated at when its request sets none. Default 4096.',
  }),
  /** How long cached spend totals, definitions and prices are trusted before they are read again. Default 5000. */
  cacheMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3_600_000 }))).annotate({
    description: 'How long cached spend totals, definitions and prices are trusted before they are read again. Default 5000.',
  }),
  /**
   * Who gets an alert for an installation- or project-scoped budget: `caller` (the person behind the call), `owner`
   * (this installation's participant) or `both`. A budget scoped to one participant, agent, trigger, thread or run
   * always alerts that person only. Default `both`: the budget is installation-wide, so `notre inbox` sees it.
   */
  alertRecipients: Schema.optionalKey(AlertRecipients).annotate({
    description: 'Who gets an alert for an installation- or project-scoped budget: caller, owner or both. Scoped budgets always alert their person only.',
    default: 'both',
  }),
})

const DecisionsConfig = Schema.Struct({
  /** Also record `Allow` verdicts next to denials. Off by default: every guarded call would write a row. */
  allowed: Schema.optionalKey(
    Schema.Struct({
      /** Percent of calls whose admissions are kept, decided per call. Default 100. */
      samplePercent: Schema.optionalKey(
        Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })).annotate({
          description: 'Percent of guarded calls whose admissions are kept, decided per call.',
          default: 100,
          [settingUnitKey]: '%',
        }),
      ),
    }),
  ).annotate({ description: 'Also record `Allow` verdicts next to denials. Off by default: every guarded call would write a row.' }),
})

const InboxConfig = Schema.Struct({
  /** Participants `@name` mentions resolve to before they post in a thread. */
  directory: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.NonEmptyString, kind: Schema.Literals(participantKinds), name: Schema.optionalKey(Schema.String) })),
  ).annotate({ description: 'Participants `@name` mentions resolve to before they post in a thread.' }),
  /** Record the notifications programs send with terminal escapes (OSC 9/99/777). On by default; the escapes are stripped from output either way. */
  terminalNotifications: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Record the notifications programs send with terminal escapes (OSC 9/99/777). On by default; the escapes are stripped from output either way.',
    default: true,
  }),
  /**
   * Notification categories, in match order: which rows reach the desktop, web push and the in-app badge, and which OS
   * sound plays (`null` = silent). A configured entry with a default id replaces that default; the remaining defaults
   * follow. Absent = the six defaults (see `notifications.categories`).
   */
  categories: Schema.optionalKey(Schema.Array(NotificationCategory)).annotate({
    description:
      'Notification categories, in match order: which rows reach the desktop, web push and the in-app badge, and which OS sound plays (`null` = silent). A configured entry with a default id replaces that default; the remaining defaults follow. Absent = the six defaults (see `notifications.categories`).',
  }),
  /**
   * Web Push (VISION §6.5): browser and installed-PWA subscriptions for a participant's inbox. Off by default, because it
   * needs a key pair and nothing can be sent until `vapidKey` resolves. `push.publicKey`, `push.subscribe`, `push.list`,
   * `push.unsubscribe` and `push.test` exist only while it is configured.
   */
  webPush: Schema.optionalKey(
    Schema.Struct({
      /** `secret:ALIAS` holding the private VAPID JWK JSON `{ kty: 'EC', crv: 'P-256', d, x, y }`. */
      vapidKey: SecretReference.annotate({ description: "`secret:ALIAS` holding the private VAPID JWK JSON `{ kty: 'EC', crv: 'P-256', d, x, y }`." }),
      /** `mailto:` or `https:` URL the push service can contact about this sender (VAPID requires one). */
      subject: Schema.String.check(Schema.isPattern(/^(mailto:|https:\/\/)/)).annotate({
        description: '`mailto:` or `https:` URL the push service can contact about this sender (VAPID requires one).',
      }),
      /** Origins allowed on top of the browser push services: a local test server or a self-hosted push service. */
      allowedEndpoints: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
        description: 'Origins allowed on top of the browser push services: a local test server or a self-hosted push service.',
      }),
      /** How long a push service keeps an undelivered message, in seconds. Default 86400 (one day). */
      ttlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 }))).annotate({
        description: 'How long a push service keeps an undelivered message, in seconds. Default 86400 (one day).',
      }),
    }),
  ).annotate({
    description:
      "Web Push (VISION §6.5): browser and installed-PWA subscriptions for a participant's inbox. Off by default, because it needs a key pair and nothing can be sent until `vapidKey` resolves. `push.publicKey`, `push.subscribe`, `push.list`, `push.unsubscribe` and `push.test` exist only while it is configured.",
  }),
})

/** The routing adapter: which channels this installation can dispatch to, and what interrupts a quiet window. */
const NotificationRoutingConfig = Schema.Struct({
  /** The channels this installation dispatches to. Default `['in-app']`: the record a person reads, nothing external. */
  channels: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: "The channels this installation dispatches to. Default ['in-app']: the record a person reads, nothing external.",
  }),
  /** The severities that interrupt a quiet window unless the person's own preference says otherwise. Default `['blocking']`. */
  breakthrough: Schema.optionalKey(Schema.Array(Schema.Literals(['blocking', 'failed', 'ready', 'info']))).annotate({
    description: "The severities that interrupt a quiet window unless the person's own preference says otherwise. Default ['blocking'].",
  }),
  /** How many recipients one event may fan out to. Default 200; a wider audience is refused, never truncated. */
  maxRecipients: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
    description: 'How many recipients one event may fan out to. Default 200; a wider audience is refused, never truncated.',
  }),
})

/** The routing contract's own name for the record a person reads, spelled here because the runtime imports no router. */
const inAppNotificationChannel = 'in-app'

/** The routing entry's config as stored: `channels` is absent when the installation never named any. */
const StoredRoutingConfig = Schema.Struct({ channels: Schema.optionalKey(Schema.Unknown) })

/**
 * The channels this installation can actually dispatch to: the in-app record always, the OS popup when notification-os is
 * installed (the one desktop delivery system), and web push when the inbox holds a VAPID key. A channel is a capability,
 * so the router must not decide one the installation never installed; an explicit `channels` list in the routing config
 * still wins, narrower or wider.
 */
const installedNotificationChannels = (config: NotrecodeConfig): ReadonlyArray<string> => {
  const inbox = Option.getOrUndefined(Schema.decodeUnknownOption(InboxConfig)(config.plugins.builtin.inbox?.config ?? {}))
  const desktop = config.plugins.builtin['notification-os']?.enabled === true
  return [...(desktop ? ['desktop'] : []), ...(inbox?.webPush === undefined ? [] : ['push']), inAppNotificationChannel]
}

/**
 * The config one built-in resolves: its own stored settings, except that the routing entry is told the channels this
 * installation installed unless it was given a list. Keeping this out of the plugin means one place knows what a runtime
 * shipped, and the plugin stays replaceable (a third-party router gets the same question, not a fork of the answer). A
 * config the router would refuse passes through untouched, so its own decoder still names the invalid field.
 */
const builtinConfig = (entry: BuiltinPlugin, config: NotrecodeConfig): Schema.Json => {
  const stored = config.plugins.builtin[entry.id]?.config ?? {}
  if (entry.id !== 'notification-routing') return stored
  const explicit = Option.getOrUndefined(Schema.decodeUnknownOption(StoredRoutingConfig)(stored))
  if (explicit?.channels !== undefined) return stored
  const settings = Option.getOrUndefined(Schema.decodeUnknownOption(NotificationRoutingConfig)(stored, { onExcessProperty: 'error' }))
  if (settings === undefined) return stored
  const resolved: Record<string, Schema.Json> = { channels: [...installedNotificationChannels(config)] }
  if (settings.breakthrough !== undefined) resolved.breakthrough = [...settings.breakthrough]
  if (settings.maxRecipients !== undefined) resolved.maxRecipients = settings.maxRecipients
  return resolved
}

/** Auto-archive: on unless turned off, because archiving is reversible and deletes nothing. */
const ThreadsConfig = Schema.Struct({
  autoArchive: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Archive a thread after archiveAfterDays without a write. Default true.',
    default: true,
  }),
  settleAfterHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8760 }))).annotate({
    description:
      'Hours without a write before a thread counts as settled: the thread list draws it under Done, and `threads.housekeeping` reports it. Default 24.',
    default: 24,
  }),
  archiveAfterDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 }))).annotate({
    description: 'Days without a write before a thread is archived, total idle. Default 7.',
    default: 7,
  }),
  sweepEveryMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))).annotate({
    description: 'How often the sweep looks for settled threads. Default 60.',
    default: 60,
  }),
  respectHolds: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Never auto-archive a thread that still holds unfinished work (an open goal, a failed last turn, a pending question, unlanded revisions). Default true.',
    default: true,
  }),
})

type ThreadsConfigShape = typeof ThreadsConfig.Type

/**
 * The threads plugin's options: the settle delay the list's Done reads, and a sweeper unless the installation turned
 * auto-archive off or the thread's setting says no.
 */
const threadsOptions = (config: ThreadsConfigShape) => {
  const settleAfter = Duration.hours(config.settleAfterHours ?? 24)
  return config.autoArchive === false
    ? { settleAfter }
    : {
        settleAfter,
        housekeeping: {
          settleAfter,
          archiveAfter: Duration.days(config.archiveAfterDays ?? 7),
          sweepEvery: Duration.minutes(config.sweepEveryMinutes ?? 60),
          respectHolds: config.respectHolds !== false,
          keep: (thread: string) =>
            resolveSetting({ key: 'threads.autoArchive', threadId: thread, schema: Schema.Boolean }).pipe(
              Effect.map(setting => Option.getOrElse(setting, () => true) === false),
            ),
        },
      }
}

/** One recipient a notification decides for, and the channels it allows, in the inbox's own channel vocabulary. */
type ReviewedNotification = ReadonlyArray<{
  readonly participant: NotificationRecipient
  readonly channels: ReadonlyArray<NotificationChannel>
}>

/** Why the router could not answer, as the inbox's delivery-policy seam takes it: bounded problem, specific detail. */
interface NotificationPolicyRefusal {
  readonly problem: string
  readonly hint: string
  readonly detail: string
}

/** A router channel in the inbox's vocabulary: the record a person reads is `inApp` there, `in-app` in routing. */
const inboxChannelOf = (channel: string): NotificationChannel | undefined =>
  channel === inAppChannel ? 'inApp' : channel === 'desktop' || channel === 'push' ? channel : undefined

const notificationRefusal = (outcome: Exclude<RouteOutcome, { _tag: 'Routed' } | { _tag: 'NoAdapter' }>): NotificationPolicyRefusal =>
  outcome._tag === 'Denied'
    ? { problem: 'notification routing refused to route an event', hint: outcome.hint, detail: outcome.message }
    : outcome._tag === 'Unsupported'
      ? { problem: `notification routing cannot decide the ${outcome.audience} audience`, hint: outcome.hint, detail: outcome.message }
      : {
          problem: 'notification routing could not read preferences for an event',
          hint: 'The row is in each recipient’s inbox (inbox.list) and desktop and web push stay quiet; run `notre doctor` for the plugin that stores notification preferences.',
          detail: outcome.message,
        }

/**
 * Every notification kind this runtime's producers declare, each with the one owner the center accepts it from. The center
 * registers them and the router lists them in Settings, so both read this one list; loaded only when either plugin loads.
 */
const producedNotificationKinds = async () => {
  // A producer this build does not ship declares no kind: nothing will ever produce it here.
  const [web, budgets, harness, queue, shell, agents, health, reviews, goals, clients, questions, mail, workspace] = await Promise.all([
    importIfInstalled(() => import('@notrecode/web-auth/notification')),
    importIfInstalled(() => import('@notrecode/budgets/notification')),
    importIfInstalled(() => import('@notrecode/ai-accounts/notification')),
    importIfInstalled(() => import('@notrecode/integration-queue/notification')),
    importIfInstalled(() => import('@notrecode/tools-core/notification')),
    importIfInstalled(() => import('@notrecode/agent-runtimes/notification')),
    importIfInstalled(() => import('@notrecode/observability/notification')),
    importIfInstalled(() => import('@notrecode/reviews/notification')),
    importIfInstalled(() => import('@notrecode/goals/notification')),
    importIfInstalled(() => import('@notrecode/server-clients/notification')),
    importIfInstalled(() => import('@notrecode/agent-loop/notification')),
    importIfInstalled(() => import('@notrecode/agent-mail/notification')),
    importIfInstalled(() => import('@notrecode/workspace-jj/notification')),
  ])
  return [
    ...(web === undefined ? [] : [{ kind: web.webAccessRequestKind, owner: { ...web.webAccessProducer, installation: null } }]),
    ...(budgets === undefined
      ? []
      : [
          { kind: budgets.budgetsThresholdKind, owner: { ...budgets.budgetsProducer, installation: null } },
          { kind: budgets.budgetsExceededKind, owner: { ...budgets.budgetsProducer, installation: null } },
        ]),
    ...(harness === undefined ? [] : [{ kind: harness.harnessUpdateAvailableKind, owner: { ...harness.harnessUpdateProducer, installation: null } }]),
    ...(queue?.queueNotificationKinds ?? []),
    ...(shell?.shellNotificationKinds ?? []),
    ...(agents?.agentRuntimeNotificationKinds ?? []),
    ...(health?.healthNotificationKinds ?? []),
    ...(reviews?.reviewNotificationKinds ?? []),
    ...(goals?.goalNotificationKinds ?? []),
    ...(clients?.serverClientNotificationKinds ?? []),
    ...(questions?.questionNotificationKinds ?? []),
    ...(mail?.mailNotificationKinds ?? []),
    ...(workspace?.workspaceNotificationKinds ?? []),
  ]
}

/**
 * The inbox's delivery-policy seam, answered by whichever router is installed: the inbox cannot import one (they compose
 * the same audience resolver, and a router may be a third-party plugin), so the runtime that composes both asks here. No
 * router answers `None`, which is the center's signal to route by category alone; a refusal keeps its own bounded health
 * message instead of a fabricated delivery.
 */
const notificationDeliveryPolicy = {
  review: (request: RouteRequest): Effect.Effect<Option.Option<ReviewedNotification>, NotificationPolicyRefusal, Kernel> =>
    Effect.gen(function* () {
      const outcome = yield* routeNotification(request)
      if (outcome._tag === 'NoAdapter') return Option.none<ReviewedNotification>()
      if (outcome._tag !== 'Routed') return yield* Effect.fail(notificationRefusal(outcome))

      const reviewed = outcome.recipients.flatMap(recipient => {
        const channels = recipient.channels.flatMap(decision => {
          const channel = decision.decision === 'deliver' ? inboxChannelOf(decision.channel) : undefined
          return channel === undefined ? [] : [channel]
        })
        return [{ participant: recipient.participant, channels }]
      })
      return Option.some(reviewed)
    }),
}

/**
 * The plugins a runtime loads unless config says otherwise, as `distribution.json` orders them. Later steps (models,
 * tools, agent loop, …) append an entry here or pass `builtins: [...builtinPlugins, entry]` to a profile; no code path
 * changes.
 */
export const declaredBuiltins: ReadonlyArray<BuiltinPlugin> = [
  builtin({
    id: 'threads',
    description: 'Threads, messages and presence.',
    enabledByDefault: true,
    manifest: { tags: ['collaboration'], area: 'general', capabilities: { operations: ['threads.*', 'messages.*', 'projects.*'] } },
    config: ThreadsConfig,
    threadSettings: ['autoArchive'],
    // Imported lazily: presence's XState machine stays out of the CLI's shared chunk.
    load: async config => {
      const threads = await loadPlugin('@notrecode/threads')
      // `projects.*` reads the installation's own participant as local, like artifacts' `path` sources.
      return [
        definePlugin({
          ...threads.makeThreadsPlugin(threadsOptions(config)),
          setup: Effect.gen(function* () {
            const runtime = yield* RuntimeConfig
            const control = yield* PluginControl
            return yield* threads.makeThreadsPlugin({
              ...threadsOptions(config),
              installation: runtime.participant,
              serverProject: control.project ?? undefined,
            }).setup
          }),
        }),
      ]
    },
  }),
  builtin({
    id: 'runs',
    description: 'Durable runs: journal, approvals, pins, recovery at boot.',
    enabledByDefault: true,
    manifest: { tags: ['agents'], area: 'models' },
    config: RunsConfig,
    // Imported lazily: the run engine and its XState machine stay out of the CLI's shared chunk.
    load: async config => {
      const { runsPlugin } = await loadPlugin('@notrecode/runs')
      const options = runsOptionsOf(config)
      // Built once for its metadata: the run engine only exists inside a setup, which is where the probe's stores are.
      const built = runsPlugin(options)
      const { elsewhereProbeJobs } = await import('./elsewhere-server.ts')
      return [
        definePlugin({
          id: built.id,
          version: built.version,
          operations: built.operations ?? [],
          setup: Effect.gen(function* () {
            // `runs.elsewhere` asks, the runtime answers: the paired servers' and enrolled machines' tokens are this
            // composition's credential. The jobs are deferred and read the installation-scope records only, so no caller and
            // no project can redirect one, and the runs side puts them on its one bounded host schedule.
            const probes = {
              jobs: elsewhereProbeJobs({
                store: yield* ConfigStore,
                secrets: yield* Secrets,
              }),
            }
            return yield* runsPlugin({ ...options, probes }).setup
          }),
        }),
      ]
    },
  }),
  // After threads and runs: the inbox observes runs.* and messages.send, so both must be in the same generation.
  builtin({
    id: 'inbox',
    description: 'Attention inbox: approvals, failures, finished runs, mentions and notifications per participant.',
    enabledByDefault: true,
    config: InboxConfig,
    manifest: {
      tags: ['collaboration'],
      area: 'general',
      requires: { plugins: ['threads', 'runs'] },
      capabilities: { operations: ['inbox.*', 'notifications.*', 'push.*'] },
    },
    load: async config => {
      const inbox = await loadPlugin('@notrecode/inbox')
      const commentMentions = await importIfInstalled(() => import('@notrecode/comments/mentions'))
      const webPush = config.webPush
      const options = {
        directory: config.directory,
        // One composed resolver serves the center and the router: membership decides most audiences, the team roster the rest.
        resolveAudience: resolveNotificationAudience,
        terminalNotifications: config.terminalNotifications,
        categories: config.categories,
        // The kinds the center accepts, each from its one in-process producer.
        notificationKinds: await producedNotificationKinds(),
        // Texts other plugins write whose @mentions reach the inbox, each observing its own write.
        mentionObservers: commentMentions === undefined ? [] : [commentMentions.commentMentions],
      }
      const center = inbox.makeInboxPlugin({ ...options, deliveryPolicy: notificationDeliveryPolicy })
      const ownedCenter = definePlugin({
        ...center,
        setup: RuntimeConfig.use(
          runtime => inbox.makeInboxPlugin({ ...options, deliveryPolicy: notificationDeliveryPolicy, notificationOwner: runtime.participant }).setup,
        ),
      })
      // Its rows are written by detached observe taps: a closing runtime lets them finish before storage closes.
      return [
        drainObserversOnClose(ownedCenter, { timeout: '2 seconds' }),
        // Its own plugin (`web-push`), so the plan says which channels send; the key resolves server-side per send.
        ...(webPush === undefined
          ? []
          : [
              drainObserversOnClose(
                definePlugin({
                  id: 'web-push',
                  version: '0.1.0',
                  operations: (await import('@notrecode/inbox/web-push')).pushOperations,
                  setup: Effect.gen(function* () {
                    const secrets = yield* Secrets
                    const plugin = inbox.webPushPlugin({ ...webPush, resolveSecret: ref => Effect.map(secrets.resolve(ref), Redacted.value) })
                    // Its contributions plus the Settings section: this package may depend on the layout plugin, the inbox
                    // may not (the layout reaches it back through tools-core). Loaded only when Web Push is configured.
                    const { contributeUi } = yield* Effect.promise(() => import('@notrecode/runtime-contracts/ui'))
                    const { serveUiFolder } = yield* Effect.promise(() => import('@notrecode/docklayout/serve-ui'))

                    const packageRoot = pluginPackageRoot('@notrecode/inbox')
                    return [
                      ...(yield* plugin.setup),
                      // A compiled `notre` has no package folder: the embedded UI map serves the Settings page instead (`root`
                      // may be undefined, and `ui.module` then answers from the bundle).
                      yield* serveUiFolder({ plugin: 'web-push', root: packageRoot }),
                      contributeUi({ plugin: 'web-push', entries: [inbox.pushSettingsSection] }),
                    ]
                  }),
                }),
                { timeout: '2 seconds' },
              ),
            ]),
      ]
    },
  }),
  // After the inbox: the center is one receiver of the neutral event, the router answers who else hears about it.
  builtin({
    id: 'notification-routing',
    description: 'Notification routing and per-person preferences: who one event reaches, and which channel may interrupt them now.',
    enabledByDefault: true,
    config: NotificationRoutingConfig,
    manifest: {
      tags: ['collaboration'],
      area: 'general',
      requires: { plugins: ['threads'] },
      capabilities: {
        operations: [
          'notify.route',
          'notifications.preferences',
          'notifications.setPreference',
          'notifications.setQuietHours',
          'notifications.mute',
          'notifications.unmute',
        ],
      },
    },
    load: async config => [
      (await loadPlugin('@notrecode/notification-routing')).notificationRoutingPlugin({
        ...config,
        resolveAudience: resolveNotificationAudience,
        kinds: (await producedNotificationKinds()).map(entry => ({ id: entry.kind.id, title: entry.kind.title, severity: entry.kind.severity })),
      }),
    ],
  }),
  // Imported lazily; its MCP client and server modules load only when a server is configured or `notre mcp` runs.
  builtin({
    id: 'mcp',
    description: 'Tool exposure (tools.list), MCP servers as mcp.<server>.<tool> operations (mcp.servers.*), events.watch, and the MCP endpoint.',
    enabledByDefault: true,
    manifest: { tags: ['integrations', 'agents'], area: 'models', hosts: ['mcp'], capabilities: { operations: ['mcp.*', 'tools.*', 'events.*'] } },
    config: McpConfig,
    load: async config => {
      const mcp = await import('@notrecode/mcp/plugin')
      return [
        mcp.mcpPlugin({
          ...(config.connectTimeoutSeconds === undefined ? {} : { connectTimeout: `${config.connectTimeoutSeconds} seconds` }),
          ...(config.retainEvents === undefined ? {} : { retainEvents: config.retainEvents }),
          ...(config.defaultExposures === undefined ? {} : { defaultExposures: config.defaultExposures }),
          ...(config.callerWrites === undefined ? {} : { callerWrites: config.callerWrites }),
          ...(config.surface === undefined ? {} : { surfaces: { mcp: config.surface } }),
        }),
      ]
    },
  }),
  builtin({
    id: 'usage',
    description: 'usage.record and usage.report over SQLite.',
    enabledByDefault: true,
    manifest: { tags: ['observability'], area: 'data' },
    config: NoConfig,
    // Imported lazily: a boot never evaluates the observability store's module.
    load: async () => {
      const { usagePlugin } = await loadPlugin('@notrecode/observability')
      return [usagePlugin]
    },
  }),
  builtin({
    id: 'decisions',
    description: 'decisions.recent: the last guard refusals, and sampled admissions when `allowed` is set.',
    enabledByDefault: true,
    // Settings names it apart from the judge's section (Decisions, the decide plugin): this one is the guard log.
    manifest: { tags: ['observability', 'security'], name: 'Decision log', area: 'data', capabilities: { operations: ['decisions.recent'] } },
    config: DecisionsConfig,
    load: async config => {
      const { makeDecisionsPlugin } = await loadPlugin('@notrecode/observability')
      return [makeDecisionsPlugin(config.allowed === undefined ? {} : { allowed: { sampleRate: (config.allowed.samplePercent ?? 100) / 100 } })]
    },
  }),
  // `plugin-manager` boots runtimes itself, so hosts append `@notrecode/plugin-manager/builtin` (like `@notrecode/config`).
  // One span per operation call costs about 5x a direct call (observability bench); off until someone wants traces.
  tracingBuiltin(),
  healthBuiltin(),
  builtin({
    id: 'budgets',
    description: 'Budgets: refuse calls before they overspend, alert at 80 %, pause runs at 100 % (cost, tokens, calls, wall time, subscription quota).',
    enabledByDefault: false,
    // Defining a budget is the opt-in: no separate `plugins enable budgets` step.
    enabledWhen: config => Schema.is(Schema.Struct({ budgets: Schema.NonEmptyArray(Schema.Json) }))(config),
    config: BudgetsConfig,
    manifest: { tags: ['agents', 'observability'], area: 'advanced', requires: { plugins: ['usage'] } },
    // Imported lazily: a boot with budgets off never evaluates the plugin.
    load: async config => {
      const { budgetsPlugin } = await loadPlugin('@notrecode/budgets')
      // The owner is the runtime's participant, known only at setup: keep the plugin's own identity and defer its setup.
      const plugin = budgetsPlugin(config)
      return [
        definePlugin({
          id: plugin.id,
          version: plugin.version,
          operations: plugin.operations ?? [],
          setup: Effect.gen(function* () {
            const owner = (yield* RuntimeConfig).participant.id
            return yield* budgetsPlugin({ ...config, owner }).setup
          }),
        }),
      ]
    },
  }),
  ...TriggersRuntime.builtins(),
  // After triggers: a goal's rounds are a trigger whose action is goals.continue.
  goalsBuiltin(),
  // After models: a plan step's Judge condition asks decide.ask, whose default judge is a separate model turn.
  decideBuiltin(),
  // After runs, threads, triggers and decide: a plan is a durable run of one kind, started by plans.start.
  plansBuiltin(),
  // After threads: wraps agent.run so a turn without an agent goes to the thread's handoff owner.
  handoffBuiltin(),
  // Off by default: every answer spends tokens on a second model; enabling it names the advisor model.
  advisorBuiltin(),
  reviewsBuiltin(),
  relayBuiltin(),
  carrierLanBuiltin(),
  // Off by default: iroh may contact n0's relays; when on, it registers a carrier the relay races against its own path.
  carrierIrohBuiltin(),
  // After threads, runs and reviews: the backlog observes messages.send and the review decisions.
  backlogBuiltin(),
  // Off by default: it lands workspaces itself, so it loads once the installation asks for a queue.
  integrationQueueBuiltin(),
  // Off by default: a shared result cache serves the fleet from this installation, so a server opts in.
  cacheBuiltin(),
  // Off by default: one batch spends N model turns and N workspaces on one task, and picks nothing on its own.
  bestOfBuiltin(),
  // On by default: a workflow runs only when someone asks for one, and nothing starts on its own.
  workflowsBuiltin(),
  // Off by default: a thread browser is a process and machine time the installation chooses to spend, and the isolation
  // the plan owes (OS sandbox, egress and portal grants) is not proven. It observes threads.archive and threads.purge.
  agentBrowserBuiltin(),
  // After triggers, threads and the backlog: agent messages wake turns; tasks claim backlog items.
  ...collabBuiltins(),
  ...ContentRuntime.builtins(),
  webToolsBuiltin(),
  // After threads: it stores messages.send attachments in a prepare step.
  artifactsBuiltin(),
  // Off by default: publishing a thread through /share/<token> is an opt-in; the route itself is always mounted.
  shareLinksBuiltin(),
  // Off by default: it opens a listener and forwards a local server, so a portal exists only when someone asks for one.
  portalsBuiltin(),
  // Off by default: a roster makes this installation visible to teammates, and a commit trailer writes its owner key
  // into a git history that may be pushed. Its `team.commitTrailers` setting is switchable per installation, project and
  // thread, and shows in `notre config` / Settings exactly like any built-in's config field.
  teamBuiltin(),
  // Off by default: when on it holds a resident Discord Gateway connection under the installation's bot token.
  chatBridgeBuiltin(),
  backupBuiltin(),
  doctorBuiltin(),
  secretsBuiltin(),
  // After secrets: the stores `secret:ALIAS` resolves from when the environment does not have it.
  secretStoresBuiltin(),
  // Off by default: each vault is another program that must already hold the value, and v1 only reads it.
  secretVaultsBuiltin(),
  prStewardBuiltin(),
  // Bounds calls made under a lease (models.invoke, fleet.run) through contributions that apply only when those load.
  poolsBuiltin(),
  // Off by default: an installation opts in per kind and names the peers it searches (nothing is published by default).
  discoveryBuiltin(),
  // On by default: the thread composer binds to a shared draft once two people watch a thread (invite-collab C7).
  draftsBuiltin(),
  // Off by default (spaces plan, lead decision 2026-11-26): about fifteen operations, a page body in the drafts store and
  // media in the artifacts store. After drafts, which every body operation calls, and before members, whose guards resolve
  // a page's scope through `spaces.scopeOf`.
  spacesBuiltin(),
  // After threads and runs: admit guards and stream wrappers on their operations. On by default, inert until the first
  // organization exists; also what keeps a guest (`guest:<inviteId>:<n>`) to its one granted thread.
  membersBuiltin(),
  // On by default: setup does no I/O and starts no fiber; the leases table appears with the first heartbeat (plugins/presence/README.md).
  builtin({
    id: 'presence',
    description: 'Who is watching a thread: heartbeat leases, an "N watching" chip in the thread header, live join and leave.',
    enabledByDefault: true,
    config: PresenceOptions,
    manifest: {
      tags: ['collaboration'],
      area: 'general',
      name: 'Presence',
      capabilities: {
        operations: [
          'presence.watch',
          'presence.list',
          'presence.leave',
          'presence.changed',
          'presence.visibility',
          'presence.setVisibility',
          'presence.whereabouts',
        ],
      },
    },
    load: async config => [(await loadPlugin('@notrecode/presence')).makePresencePlugin(config)],
  }),
  // On by default: setup does no I/O and scans nothing; `$USER` is read once and the tables appear with the first
  // profile read (plugins/participants/README.md).
  builtin({
    id: 'participants',
    description: 'Display names, kind badges, colors and avatars for every participant, with a nickname each viewer picks.',
    enabledByDefault: true,
    config: ParticipantsOptions,
    manifest: {
      tags: ['collaboration'],
      area: 'general',
      name: 'Participants',
      capabilities: {
        operations: [
          'participants.get',
          'participants.resolve',
          'participants.set',
          'participants.setFor',
          'participants.nickname',
          'participants.list',
          'participants.avatar',
          'participants.announce',
        ],
      },
    },
    load: async config => [(await loadPlugin('@notrecode/participants')).makeParticipantsPlugin(config)],
  }),
  // On by default: setup does no I/O and starts no fiber in a process that serves nothing; a serving process keeps one
  // registry, one row per session and a bounded queue drained by one fiber (plugins/server-clients/README.md).
  builtin({
    id: 'server-clients',
    description: 'Who is connected to this installation’s server, what each client is running now and the session history.',
    enabledByDefault: true,
    config: ServerClientsOptions,
    manifest: {
      tags: ['remote', 'observability'],
      area: 'advanced',
      name: 'Server clients',
      capabilities: { operations: ['server.*', 'clients.*'] },
    },
    load: async config => [(await loadPlugin('@notrecode/server-clients')).makeServerClientsPlugin(config)],
  }),
  layoutBuiltin(),
  // The web UI's WebMCP tools are the `webmcp` package's own entry, declared at the end of this list. After them: the
  // terminal channel pairs a running `notre tui` the way WebMCP pairs a page.
  tuiBuiltin(),
  webBuiltin(),
  // Not the theme's `web`: the served UI is its own built-in, so an installation can serve the page (`web-app`) without
  // changing the UI's theme. How a browser signs in to it is `web-auth`, which a loopback server may switch off.
  webAppBuiltin(),
  webAuthBuiltin(),
  // Off by default: OS popups with one-click actions for the person at this machine, after the inbox that accepts them.
  osNotificationsBuiltin(),
  // On by default: setup does no I/O and starts no fiber, and its tables appear with the first invitation. After the
  // grant, the browser link, the guest profile and the member rule it composes (invite-collab lead decision).
  invitesBuiltin(),
  // Last: block uses and hooks attach to operations every other built-in defines.
  compositionsBuiltin(),
  externalHooksBuiltin(),
  // Off by default: DSH/Cordis plugins loaded unmodified, each as an isolated stdio plugin through plugins.install.
  dshCompatBuiltin(),
  // DSH plugins ported natively (policies and references off by default, agent-plan on), after the operations they guard or extend.
  ...DshPortsRuntime.builtins(),
  // After runs and threads: its collectors wrap runs.reject, runs.retry and messages.send when those load.
  selfImproveBuiltin(),
  // Agent presets: the agent loop asks agentPresets.resolve at turn start; a thread without a preset runs unchanged.
  agentPresetsBuiltin(),
  // After every owner: leftovers.list fans out over the kinds processes, workspace-jj, runs and artifacts contribute.
  // On by default: setup does no I/O and starts no child until work begins. One OS sleep inhibitor, reference-counted
  // over the operations that mean work is in flight here (runs.drive, fleet.run, fleet.exec, tests.run).
  keepAwakeBuiltin(),
  startersBuiltin(),
  // After threads and agent-loop: its three operations create and read a child thread and run its turn.
  sideChatBuiltin(),
  leftoversBuiltin(),
  // After every owner: activity.list fans out over the kinds runs, observability, triggers, server-clients and the
  // plugin host contribute (the last one from this built-in, since the host has no package of its own).
  activityBuiltin(),
  // The packages that carry their own entry, generated in `builtin-entries.gen.ts` from the distribution: declaring them
  // keeps a build that ships one of them honest, and the profile above decides which of them boot.
  ...Object.values(pluginBuiltinEntries).map(entry => entry()),
]

/**
 * The built-in ids the distribution's default profile names, in order. A distribution is data
 * (plans/work/composition.md): the plugin packages a build ships, plus a default profile in the format `notre --profile`
 * reads. This file declares the entries; that profile selects them, and its record's order is the boot order.
 */
const distributedBuiltinIds = Object.keys(distributionProfile.document.config?.plugins?.builtin ?? {})

/**
 * The registry a distribution's default profile names: every entry it lists, in that order. An id it names that no entry
 * declares has no code to load, so it is a broken distribution rather than a quiet boot. An entry it leaves out is
 * skipped: a build that ships fewer packages boots the set it has, instead of refusing to start over a plugin it does
 * not contain.
 */
export const fromDistribution = (options: {
  readonly declared: ReadonlyArray<BuiltinPlugin>
  /** The built-in ids the profile names, in its order. */
  readonly ids: ReadonlyArray<string>
  /**
   * The `enabled` the profile ships per id. It becomes the entry's default rather than a config switch: a shipped off is
   * not a person's choice, so another entry's `requires.plugins` still turns it on.
   */
  readonly shipped?: Readonly<Record<string, boolean>>
}): ReadonlyArray<BuiltinPlugin> => {
  const byId = new Map(options.declared.map(entry => [entry.id, entry]))
  const undeclared = options.ids.filter(id => !byId.has(id))
  if (undeclared.length > 0)
    throw new Error(
      `packages/runtime/distribution.json disagrees with the built-in entries this package declares: ${undeclared
        .map(id => `${id} is listed but not declared`)
        .join('; ')}`,
    )
  return options.ids.flatMap(id => {
    const entry = byId.get(id)
    const shipped = options.shipped?.[id]
    if (entry === undefined) return []
    return [shipped === undefined ? entry : { ...entry, enabledByDefault: shipped }]
  })
}

/** The built-in entries this package ships, in the order the distribution's default profile lists them. */
export const builtinPlugins: ReadonlyArray<BuiltinPlugin> = fromDistribution({
  declared: declaredBuiltins,
  ids: distributedBuiltinIds,
  shipped: Record.filterMap(distributionProfile.document.config?.plugins?.builtin ?? {}, settings =>
    settings.enabled === undefined ? Result.failVoid : Result.succeed(settings.enabled),
  ),
})

/**
 * The enabled built-ins' plugins, in list order. Unknown ids and invalid plugin configs fail with a recovery hint; an id
 * only the user profile names is skipped, since one profile serves entry points that ship different built-ins.
 */
export const resolveBuiltins = (options: {
  readonly builtins: ReadonlyArray<BuiltinPlugin>
  readonly config: NotrecodeConfig
  /**
   * Keep only these of the enabled entries, plus what they require: the CLI's one-shot query boot. An id the config
   * leaves off stays off; the catalog itself is unchanged, so config validation and the settings registry see every entry.
   */
  readonly only?: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const known = new Set(options.builtins.map(entry => entry.id))
    const fromProfile = new Set(options.config.profile?.builtinIds ?? [])
    const unknown = Object.keys(options.config.plugins.builtin).filter(id => !known.has(id) && !fromProfile.has(id))
    if (unknown.length > 0)
      return yield* invalidConfig({
        file: null,
        problem: `plugins.builtin names unknown plugins: ${unknown.join(', ')}`,
        hint: `Use one of ${[...known].join(', ')}; hot plugins go in a plugin directory instead.`,
      })
    // `requires.plugins` is a dependency, not a note: enabling an entry enables the built-ins it needs, transitively,
    // so a runtime that contributes to `agent.run` never loads without the loop that defines it (the generation would be
    // rejected for everyone who boots this set). A required id this entry point does not ship stays a reported gap
    // (`plugins.list` missing), never a silent half-load.
    const byId = new Map(options.builtins.map(entry => [entry.id, entry]))
    const withRequirements = (ids: Iterable<string>) => {
      const closed = new Set(ids)
      const pending = [...closed]
      while (pending.length > 0) {
        const entry = byId.get(pending.pop() ?? '')
        if (entry === undefined) continue
        for (const required of requiredPlugins(entry.manifest ?? {})) {
          if (!byId.has(required.id) || closed.has(required.id)) continue
          // An explicit `enabled: false` wins over another entry's requirement: the user turned that built-in off, and a
          // dependency must not turn it back on behind their back (`withoutOrphans` then leaves the dependent out).
          if (options.config.plugins.builtin[required.id]?.enabled === false) continue
          closed.add(required.id)
          pending.push(required.id)
        }
      }
      return closed
    }
    // An entry whose required built-in stays off is left out too, transitively: loaded, it would contribute to operations
    // nobody defines and the whole generation would be rejected, every surface and `notre plugins enable` with it (golden
    // rule 1). `plugins.list` reports such an entry as enabled but not serving.
    const withoutOrphans = (ids: Set<string>) => {
      const kept = new Set(ids)
      let dropped = true
      while (dropped) {
        dropped = false
        for (const id of kept) {
          const missing = requiredPlugins(byId.get(id)?.manifest ?? {}).some(required => byId.has(required.id) && !kept.has(required.id))
          if (!missing) continue
          kept.delete(id)
          dropped = true
        }
      }
      return kept
    }
    const enabledIds = withoutOrphans(withRequirements(options.builtins.filter(entry => isBuiltinEnabled(entry, options.config)).map(entry => entry.id)))
    const only = options.only
    const kept = only === undefined ? enabledIds : withoutOrphans(withRequirements([...enabledIds].filter(id => only.includes(id))))
    const enabled = options.builtins.filter(entry => kept.has(entry.id))
    const attempted = yield* Effect.forEach(enabled, entry =>
      BootTrace.phase('plugin resolve', entry.resolve(builtinConfig(entry, options.config)), entry.id).pipe(
        Effect.map(plugins => ({ id: entry.id, plugins, installed: true })),
        // A build that does not ship the entry's package boots without it (golden rule 1); `plugins.list` shows it as
        // enabled but not serving.
        Effect.catchTag('BuiltinNotInstalled', () => Effect.succeed({ id: entry.id, plugins: [], installed: false })),
        Effect.mapError(error =>
          invalidConfig({
            file: null,
            problem: `plugins.builtin.${entry.id}.config is invalid: ${error.message}`,
            hint: `Fix it with \`notre plugins configure ${entry.id}\`, or turn the entry off with \`notre plugins disable ${entry.id}\`.`,
          }),
        ),
      ),
    )

    // An entry that requires one left out is left out too, transitively, like a requirement switched off.
    const serving = withoutOrphans(new Set(attempted.filter(entry => entry.installed).map(entry => entry.id)))
    const resolved = attempted.filter(entry => serving.has(entry.id))
    return {
      ids: resolved.map(entry => entry.id),
      plugins: resolved.flatMap(entry => entry.plugins),
      /** Built-in id → the plugin ids it loaded (one entry may load several plugins). */
      members: Object.fromEntries(resolved.map(entry => [entry.id, entry.plugins.map(plugin => plugin.id)])),
      definitions: () =>
        Object.fromEntries(resolved.map(entry => [entry.id, entry.plugins.flatMap(plugin => (plugin.operations ?? []).map(operation => operation.id))])),
    }
  })
