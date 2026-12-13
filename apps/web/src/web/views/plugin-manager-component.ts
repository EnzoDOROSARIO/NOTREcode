import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { HistoryEntry, pluginsHistory, pluginsRevert, ReloadOutcome } from '@notrecode/plugin-host/contracts'
import {
  type FileChange,
  type GenerationChange,
  PackPlan,
  PackSummary,
  PluginDetail,
  PluginSummary,
  packsInstall,
  packsList,
  packsPreview,
  packsRemove,
  packsUpdate,
  pluginsDisable,
  pluginsEnable,
  pluginsImpact,
  pluginsInfo,
  pluginsInstall,
  pluginsList,
  pluginsRemove,
  PluginImpact,
} from '@notrecode/plugin-manager/contracts'
import { Context, Effect, Layer, Option, Schema, Stream } from 'effect'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { describeError } from '../errors.ts'
import { ProfileTarget, SaveTarget, SaveTargets } from './save-target.ts'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { KernelClient } from '../kernel-client.ts'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { segmented } from '../design/segmented.ts'
import { PluginGroups, PluginTagFilter } from '../plugin-groups.ts'
import { PageUrl, PluginOrigin, PluginStatusFilter } from '../url-state.ts'
import { pluginTagTitles } from '@notrecode/runtime-contracts/plugin-tag'
import { PluginVersions } from '@notrecode/plugin-manager/plugin-versions'
import { pluginSettings } from '@notrecode/web-plugin/settings-form'
import { disableCommand } from '@notrecode/runtime-contracts/plugin-surface'

/**
 * Settings › Plugins as an Effect UI island (`effect-ui/island.ts`): every plugin with its switch, a search, an info
 * sheet with its settings (Settings' own form, `settings-form.ts`), install from a directory, git URL or npm package, and packs. Every
 * change is a plugin-manager operation, read and written through the page's connection; the shell hands it only the
 * Plugins panel's install request, and the island tells the page when that install form closed (the shell reloads plugin
 * UI on the new generation itself) (`plans/30-effect-ui.md`, phase 1).
 */
/** What a change leaves for the person to do, from the plugin that knows (`ChangeResult.followUps`). */
const FollowUp = Schema.Struct({ plugin: Schema.String, message: Schema.String, next: Schema.String })

export const PluginManagerMessage = UiSchema.TaggedEnum({
  Loaded: {
    plugins: Schema.Array(PluginSummary),
    packs: Schema.Array(PackSummary),
    /** The profile that applies here (`profiles.list`); absent when nothing answered. */
    profile: Schema.optionalKey(Schema.NullOr(ProfileTarget)),
  },
  /** Saving to: where the next switch goes. */
  ChoseTarget: { target: SaveTarget },
  /** New profile's name as typed; `null` closes it. */
  ProfileDrafted: { name: Schema.NullOr(Schema.String) },
  CreateProfileAsked: {},
  ProfileCreated: { error: Schema.String },
  Typed: { value: Schema.String },
  Toggled: { id: Schema.String, enabled: Schema.Boolean },
  Opened: { id: Schema.String },
  /** The address bar moved (Back or Forward): this search and this open sheet are the ones it names now. */
  OpenedByUrl: { query: Schema.String, id: Schema.String, origin: PluginOrigin, status: PluginStatusFilter, tag: PluginTagFilter },
  /** The origin segment: every plugin, the built-in ones or the installed ones. */
  ChoseOrigin: { origin: PluginOrigin },
  /** The status segment: every plugin, the ones on, off, or needing attention. */
  ChoseStatus: { status: PluginStatusFilter },
  /** A tag chip: every plugin, or the ones tagged with it; pressing the chosen one again shows every plugin. */
  ChoseTag: { tag: PluginTagFilter },
  ReceivedDetail: { detail: PluginDetail },
  /** Every plugin version this installation tried; the open sheet shows the ones of its plugin file. */
  LoadedVersions: { entries: Schema.Array(HistoryEntry) },
  /** Serve the recorded version `to` of the open plugin's file again. */
  Revert: { to: Schema.Number },
  Closed: {},
  /** Open the sheet's plugin as a dock panel of its own (VS Code's extension editor). */
  OpenedAsPanel: { id: Schema.String },
  OpenedInstall: {},
  ClosedInstall: {},
  SourceTyped: { value: Schema.String },
  PathTyped: { value: Schema.String },
  Install: {},
  AskedGrant: { missing: Schema.Array(Schema.String) },
  GrantInstall: {},
  ClickedRevert: { to: Schema.Number },
  ClickedRemove: {},
  ClickedRemovePack: { name: Schema.String },
  /** A person said no to a destructive action's question: nothing runs. */
  DeclinedConfirm: {},
  Remove: {},
  PreviewPack: { name: Schema.String, source: Schema.String, update: Schema.Boolean },
  ReceivedPlan: { plan: PackPlan, name: Schema.String, source: Schema.String, update: Schema.Boolean },
  ClosedPlan: {},
  PackSourceTyped: { value: Schema.String },
  ApplyPack: {},
  RemovePack: { name: Schema.String },
  Changed: { notice: Schema.String, open: Schema.String },
  /** What turning one plugin off would do, read before the switch acts (`plugins.impact`). */
  ReceivedImpact: { impact: PluginImpact },
  /** A person said yes to turning a plugin off with the plugins that need it. */
  ConfirmedDisable: { id: Schema.String },
  /** A disable finished: what it wrote, what other plugins say is left to do, and the set Undo turns back on. */
  Disabled: { notice: Schema.String, open: Schema.String, followUps: Schema.Array(FollowUp), undo: Schema.Array(Schema.String) },
  /** Undo the last disable: turn exactly its set back on. */
  Undo: {},
  /** Another client changed plugins: the list and the packs are read again. */
  Reload: {},
  Failed: { message: Schema.String },
})
export type PluginManagerMessage = typeof PluginManagerMessage.Type

/**
 * What the island tells the page: the install form closed (cancelled, or finished by an install), so its request can go;
 * or a plugin should open as its own panel.
 */
export const PluginManagerEvents = UiSchema.TaggedEnum({
  InstallClosed: {},
  /** Open one plugin as a dock panel of its own (the `plugin` panel kind the plugin manager contributes). */
  OpenPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) },
})
export type PluginManagerEvents = typeof PluginManagerEvents.Type

type PackTarget = { readonly name: string; readonly source: string; readonly update: boolean }

/** One line saying what a change wrote and which plugins the new generation added, removed or changed. */
const changeNotice = (verb: string, files: ReadonlyArray<FileChange>, generation: GenerationChange | null) => {
  const plugins =
    generation === null ? [] : [...generation.added.map(id => `+${id}`), ...generation.removed.map(id => `−${id}`), ...generation.changed.map(id => `~${id}`)]
  return [
    verb,
    ...files.map(file => `${PluginVersions.fileName(file.file)}: ${file.change}`),
    ...(generation === null ? [] : [`generation ${generation.generation}${plugins.length === 0 ? '' : ` ${plugins.join(' ')}`}`]),
  ].join(' · ')
}

/** What a revert did: the version now serving and the generation it loaded as, or why it was refused. */
const revertNotice = (id: string, outcome: ReloadOutcome): string => {
  switch (outcome._tag) {
    case 'Reverted':
      return [
        `Reverted ${outcome.plugins.length === 0 ? id : outcome.plugins.join(', ')} to version ${outcome.entry}`,
        `generation ${outcome.generation}`,
      ].join(' · ')
    case 'Kept':
      return `Kept the version that serves: ${outcome.reason}`
    case 'Reloaded':
      return `Reloaded version ${outcome.entry} as generation ${outcome.generation}`
    case 'Unchanged':
      return 'Nothing changed.'
  }
}

/**
 * A failed call as the page says it: the error's own sentence and its recovery hint, never its internal tag. The tag is
 * a wire name (`PluginOperationFailed`) that reads as a crash beside a form a person typed into; `describeError` keeps
 * it for the errors whose tag is the whole message, and this drops it where a sentence follows.
 */
export const failureText = (error: unknown): string => {
  const described = describeError(error)
  const tagged = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }))(error)
  return Option.isSome(tagged) && described.startsWith(`${tagged.value._tag}: `) ? described.slice(tagged.value._tag.length + 2) : described
}

const failed = (error: unknown) => Effect.succeed(PluginManagerMessage.Failed({ message: failureText(error) }))

export class LoadPlugins extends Command.Service<LoadPlugins>()('plugin-manager-island/LoadPlugins', {
  args: {},
  success: PluginManagerMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        Effect.all([client.invoke(pluginsList, {}), client.invoke(packsList, {}), SaveTargets.load(client)], { concurrency: 'unbounded' }).pipe(
          Effect.map(([plugins, packs, profile]) => PluginManagerMessage.Loaded({ plugins, packs, profile })),
          Effect.catch(failed),
        )
    }),
  )
}

export class LoadPluginDetail extends Command.Service<LoadPluginDetail>()('plugin-manager-island/LoadPluginDetail', {
  args: { id: Schema.String },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invoke(pluginsInfo, { id }).pipe(
          Effect.map(detail => PluginManagerMessage.ReceivedDetail({ detail })),
          Effect.catch(failed),
        )
    }),
  )
}

export class LoadPluginVersions extends Command.Service<LoadPluginVersions>()('plugin-manager-island/LoadPluginVersions', {
  args: {},
  success: PluginManagerMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(pluginsHistory, {}).pipe(
          Effect.map(entries => PluginManagerMessage.LoadedVersions({ entries })),
          Effect.catch(failed),
        )
    }),
  )
}

/** Serve a recorded version of a plugin file again, writing its files back so it also survives a restart. */
export class RevertPluginVersion extends Command.Service<RevertPluginVersion>()('plugin-manager-island/RevertPluginVersion', {
  args: { id: Schema.String, to: Schema.Number, restoreFiles: Schema.Boolean },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (args: { readonly id: string; readonly to: number; readonly restoreFiles: boolean }) =>
        client.invoke(pluginsRevert, { to: args.to, restoreFiles: args.restoreFiles }).pipe(
          Effect.map(outcome => PluginManagerMessage.Changed({ notice: revertNotice(args.id, outcome), open: args.id })),
          Effect.catch(failed),
        )
    }),
  )
}

/** A switch's file: `null` this machine, `profile` the person's own profile (Saving to). */
const SwitchTarget = Schema.NullOr(Schema.Literal('profile'))
type SwitchTarget = typeof SwitchTarget.Type

/** New profile: one of the person's own, from the built-in that applies, made the one that applies (R14). */
class CreatePluginsProfile extends Command.Service<CreatePluginsProfile>()('plugin-manager-island/CreateProfile', {
  args: { name: Schema.String, from: Schema.NullOr(ProfileTarget) },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ name, from }: { readonly name: string; readonly from: ProfileTarget | null }) =>
        SaveTargets.create(client, { name, from }).pipe(
          Effect.as(PluginManagerMessage.ProfileCreated({ error: '' })),
          Effect.catch(error => Effect.succeed(PluginManagerMessage.ProfileCreated({ error: describeError(error) }))),
        )
    }),
  )
}

export class SetPluginEnabled extends Command.Service<SetPluginEnabled>()('plugin-manager-island/SetPluginEnabled', {
  args: { id: Schema.String, enabled: Schema.Boolean, open: Schema.String, withDependents: Schema.Boolean, scope: SwitchTarget },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (args: {
        readonly id: string
        readonly enabled: boolean
        readonly open: string
        readonly withDependents: boolean
        readonly scope: SwitchTarget
      }) => {
        const target = args.scope === null ? { id: args.id } : { id: args.id, scope: args.scope }
        return (
          args.enabled
            ? client.invoke(pluginsEnable, target)
            : client.invoke(pluginsDisable, args.withDependents ? { ...target, withDependents: true } : target)
        ).pipe(
          Effect.map(result => {
            const notice = changeNotice(
              `${args.enabled ? 'Enabled' : 'Disabled'} ${(result.turnedOff ?? [result.id]).join(', ')}`,
              result.files,
              result.generation,
            )
            return args.enabled
              ? PluginManagerMessage.Changed({ notice, open: args.open })
              : PluginManagerMessage.Disabled({ notice, open: args.open, followUps: result.followUps ?? [], undo: result.turnedOff ?? [result.id] })
          }),
          Effect.catch(failed),
        )
      }
    }),
  )
}

/** `plugins.impact`: what a switch would turn off with the plugin, before it acts. */
export class LoadImpact extends Command.Service<LoadImpact>()('plugin-manager-island/LoadImpact', {
  args: { id: Schema.String },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invoke(pluginsImpact, { id }).pipe(
          Effect.map(impact => PluginManagerMessage.ReceivedImpact({ impact })),
          Effect.catch(failed),
        )
    }),
  )
}

/** Undo: turns the set back on one by one, requirements first, as the disable named them. */
export class EnablePlugins extends Command.Service<EnablePlugins>()('plugin-manager-island/EnablePlugins', {
  args: { ids: Schema.Array(Schema.String), scope: SwitchTarget },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ ids, scope }: { readonly ids: ReadonlyArray<string>; readonly scope: SwitchTarget }) =>
        Effect.forEach(ids, id => client.invoke(pluginsEnable, scope === null ? { id } : { id, scope }), { concurrency: 1, discard: true }).pipe(
          Effect.map(() => PluginManagerMessage.Changed({ notice: `Turned back on ${ids.join(', ')}`, open: '' })),
          Effect.catch(failed),
        )
    }),
  )
}

/** The page's connection, as a service body reads it. */
type KernelClientShape = Context.Service.Shape<typeof KernelClient>

/** `plugins.install` args: the optional `path` and `grant` appear only when they have a value (exact optional keys). */
const installInput = (args: { readonly source: string; readonly path: string; readonly grant: ReadonlyArray<string> }) => {
  if (args.path !== '') {
    const withPath = { source: args.source, path: args.path }
    return args.grant.length === 0 ? withPath : { ...withPath, grant: args.grant }
  }
  const plain = { source: args.source }
  return args.grant.length === 0 ? plain : { ...plain, grant: args.grant }
}

export class InstallPlugin extends Command.Service<InstallPlugin>()('plugin-manager-island/InstallPlugin', {
  args: { source: Schema.String, path: Schema.String, grant: Schema.Array(Schema.String) },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (args: { readonly source: string; readonly path: string; readonly grant: ReadonlyArray<string> }) =>
        client.invoke(pluginsInstall, installInput(args)).pipe(
          Effect.map(result =>
            PluginManagerMessage.Changed({
              notice: changeNotice(`Installed ${result.id} ${result.version}`, result.files, result.generation),
              open: result.id,
            }),
          ),
          // The plugin asks for permissions: list them in the dialog and install only once the user grants them.
          Effect.catchTag('PluginPermissionsMissing', error => Effect.succeed(PluginManagerMessage.AskedGrant({ missing: [...args.grant, ...error.missing] }))),
          Effect.catch(failed),
        )
    }),
  )
}

export class RemovePlugin extends Command.Service<RemovePlugin>()('plugin-manager-island/RemovePlugin', {
  args: { id: Schema.String },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invoke(pluginsRemove, { id, confirm: true }).pipe(
          Effect.map(result => PluginManagerMessage.Changed({ notice: changeNotice(`Removed ${result.id}`, result.files, result.generation), open: '' })),
          Effect.catch(failed),
        )
    }),
  )
}

/** A typed source wins over a name: a directory, a Claude Code plugin folder or marketplace, a git URL. */
const selectorOf = (target: PackTarget) => (target.source === '' ? { name: target.name } : { source: target.source })

class PreviewPack extends Command.Service<PreviewPack>()('plugin-manager-island/PreviewPack', {
  args: { name: Schema.String, source: Schema.String, update: Schema.Boolean },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (target: PackTarget) =>
        client.invoke(packsPreview, selectorOf(target)).pipe(
          Effect.map(plan => PluginManagerMessage.ReceivedPlan({ plan, name: target.name, source: target.source, update: target.update })),
          Effect.catch(failed),
        )
    }),
  )
}

/** The call a pack apply makes: an update of the installed pack, or an install from its selector. */
const applyCall = (client: KernelClientShape, target: PackTarget) => {
  if (!target.update) return client.invoke(packsInstall, { ...selectorOf(target), confirm: true })
  if (target.source === '') return client.invoke(packsUpdate, { name: target.name, confirm: true })
  return client.invoke(packsUpdate, { name: target.name, source: target.source, confirm: true })
}

class ApplyPack extends Command.Service<ApplyPack>()('plugin-manager-island/ApplyPack', {
  args: { name: Schema.String, source: Schema.String, update: Schema.Boolean },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (target: PackTarget) =>
        applyCall(client, target).pipe(
          Effect.map(result =>
            PluginManagerMessage.Changed({
              notice: changeNotice(
                `${target.update ? 'Updated' : 'Installed'} pack ${result.pack} (${result.items.filter(item => item.action !== 'unchanged' && item.action !== 'skip').length} items)`,
                result.files,
                result.generation,
              ),
              open: '',
            }),
          ),
          Effect.catch(failed),
        )
    }),
  )
}

export class RemovePack extends Command.Service<RemovePack>()('plugin-manager-island/RemovePack', {
  args: { name: Schema.String },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ name }: { readonly name: string }) =>
        client.invoke(packsRemove, { name, confirm: true }).pipe(
          Effect.map(result =>
            PluginManagerMessage.Changed({
              notice: changeNotice(`Removed pack ${result.pack} (${result.items.length} items reverted)`, result.files, result.generation),
              open: '',
            }),
          ),
          Effect.catch(failed),
        )
    }),
  )
}

/** The page-dialog question a person answers before a destructive action: its yes is the only path to the action. */
const askFirst = (
  dialogs: Context.Service.Shape<typeof PageDialog>,
  question: {
    readonly title: string
    readonly body: string
    readonly confirmLabel: string
    readonly tone: 'primary' | 'danger'
    readonly yes: PluginManagerMessage
  },
) =>
  askPerson<PluginManagerMessage>(dialogs, {
    plugin: 'plugin-manager',
    ...question,
    no: PluginManagerMessage.DeclinedConfirm(),
    busy: message => PluginManagerMessage.Failed({ message }),
  })

/**
 * Turning off a plugin others need (JetBrains' "disable dependents" dialog): what goes off with it, what loses a feature
 * and how much UI disappears, and the one button that turns them all off. No is the default.
 */
export class AskDisable extends Command.Service<AskDisable>()('plugin-manager-island/AskDisable', {
  args: { id: Schema.String, turnsOff: Schema.Array(Schema.String), degrades: Schema.Array(Schema.String), ui: Schema.Number },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return (args: { readonly id: string; readonly turnsOff: ReadonlyArray<string>; readonly degrades: ReadonlyArray<string>; readonly ui: number }) =>
        askFirst(dialogs, {
          title: `Turn off ${args.id}?`,
          body: [
            `${args.turnsOff.join(', ')} ${args.turnsOff.length === 1 ? 'needs' : 'need'} it and will turn off too.`,
            args.degrades.length === 0 ? '' : `${args.degrades.join(', ')} will lose what ${args.degrades.length === 1 ? 'it calls' : 'they call'} on it.`,
            args.ui === 0 ? '' : `${args.ui} piece${args.ui === 1 ? '' : 's'} of UI will disappear.`,
            'Undo turns them all back on.',
          ]
            .filter(line => line !== '')
            .join(' '),
          confirmLabel: `Turn off ${args.id} and ${args.turnsOff.length} plugin${args.turnsOff.length === 1 ? '' : 's'}`,
          tone: 'danger',
          yes: PluginManagerMessage.ConfirmedDisable({ id: args.id }),
        })
    }),
  )
}

export class AskRemovePack extends Command.Service<AskRemovePack>()('plugin-manager-island/AskRemovePack', {
  args: { name: Schema.String },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return ({ name }: { readonly name: string }) =>
        askFirst(dialogs, {
          title: 'Remove this plugin pack?',
          body: `${name}: removing a pack takes out what it added and puts back what it changed.`,
          confirmLabel: 'Remove',
          tone: 'danger',
          yes: PluginManagerMessage.RemovePack({ name }),
        })
    }),
  )
}

/** `also` is the sentence naming the other plugin files the revert rewrites, `''` when it touches this plugin alone. */
export class AskRevert extends Command.Service<AskRevert>()('plugin-manager-island/AskRevert', {
  args: { id: Schema.String, to: Schema.Number, also: Schema.String },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return (args: { readonly id: string; readonly to: number; readonly also: string }) =>
        askFirst(dialogs, {
          title: 'Revert to the previous version?',
          body: args.also === '' ? args.id : `${args.id}.${args.also}`,
          confirmLabel: 'Revert',
          tone: 'primary',
          yes: PluginManagerMessage.Revert({ to: args.to }),
        })
    }),
  )
}

export class AskRemovePlugin extends Command.Service<AskRemovePlugin>()('plugin-manager-island/AskRemovePlugin', {
  args: { id: Schema.String },
  success: PluginManagerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return ({ id }: { readonly id: string }) =>
        askFirst(dialogs, {
          title: 'Remove this plugin?',
          body: `${id}: its files, lock entry and settings are deleted.`,
          confirmLabel: 'Remove',
          tone: 'danger',
          yes: PluginManagerMessage.Remove(),
        })
    }),
  )
}

/** The Commands the panel runs, and the services their layers provide at mount. */
type ManagerService =
  | CreatePluginsProfile
  | LoadImpact
  | AskDisable
  | EnablePlugins
  | LoadPlugins
  | LoadPluginDetail
  | LoadPluginVersions
  | RevertPluginVersion
  | SetPluginEnabled
  | InstallPlugin
  | RemovePlugin
  | PreviewPack
  | ApplyPack
  | RemovePack
  | AskRemovePack
  | AskRevert
  | AskRemovePlugin

const PluginManagerModel = Schema.Struct({
  plugins: Schema.Array(PluginSummary),
  packs: Schema.Array(PackSummary),
  query: Schema.String,
  origin: PluginOrigin,
  status: PluginStatusFilter,
  tag: PluginTagFilter,
  /** The plugin whose info sheet is open; `''` shows the list. */
  selected: Schema.String,
  detail: Schema.NullOr(PluginDetail),
  /** The versions this installation tried to load, as `plugins.history` reports them. */
  versions: Schema.Array(HistoryEntry),
  installOpen: Schema.Boolean,
  installSource: Schema.String,
  installPath: Schema.String,
  /** The permissions the plugin being installed asks for, waiting for the user to grant them; empty when none are pending. */
  installGrant: Schema.Array(Schema.String),
  /** What installing or updating a pack would do, shown before it is applied. */
  packPlan: Schema.NullOr(PackPlan),
  /** How the plan was asked for: a pack name, or a source (a directory, a Claude Code plugin, a git URL) typed in. */
  packTarget: Schema.Struct({ name: Schema.String, source: Schema.String, update: Schema.Boolean }),
  packSource: Schema.String,
  busy: Schema.Boolean,
  /** What the last change wrote and loaded. */
  notice: Schema.String,
  /** What the last disable left for the person to do, from the plugins that know. */
  followUps: Schema.Array(FollowUp),
  /** The set the last disable turned off, for Undo; empty when there is nothing to undo. */
  undo: Schema.Array(Schema.String),
  error: Schema.String,
  /** Where the next switch goes (Saving to). */
  saveTo: SaveTarget,
  /** The profile that applies here, `null` when none does. */
  profile: Schema.NullOr(ProfileTarget),
  /** New profile's name while it is open. */
  profileDraft: Schema.NullOr(Schema.String),
  profileError: Schema.String,
})
type PluginManagerModel = typeof PluginManagerModel.Type

/** The file a switch goes to: the person's own profile while Saving to names it, else this machine. */
const switchScope = (model: PluginManagerModel): SwitchTarget => (SaveTargets.scopeOf(model) === null ? null : 'profile')

/** A step the panel takes: the Model it holds, and the Commands it runs. */
interface ManagerStep {
  readonly model: PluginManagerModel
  readonly commands: ReadonlyArray<Command.Command<PluginManagerMessage, ManagerService>>
}

/** What an update handler changes: the step a decision becomes, with its Commands when the decision writes. */
interface ManagerSetter {
  set(model: PluginManagerModel): Component.Step<PluginManagerModel, PluginManagerMessage, PluginManagerEvents, any, any>
}

const step = (apply: ManagerSetter, next: ManagerStep): Component.Step<PluginManagerModel, PluginManagerMessage, PluginManagerEvents, any, any> =>
  apply.set(next.model).run(...next.commands)

const fieldBase = {
  boxSizing: 'border-box',
  width: '100%',
  minHeight: '32px',
  paddingBlock: 0.5,
  paddingInline: 1,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'md',
  backgroundColor: 'bg-raised',
  color: 'fg',
  font: 'inherit',
  fontSize: 'md',
  _focus: { borderColor: 'border-strong' },
  phone: { minHeight: '44px' },
} as const

const dotBase = { flex: 'none', width: '8px', height: '8px', borderRadius: 'round' } as const

const dots = {
  enabled: css.class(dotBase, { backgroundColor: 'success' }),
  'settings-only': css.class(dotBase, { backgroundColor: 'border-strong' }),
  disabled: css.class(dotBase, { backgroundColor: 'border-strong' }),
  failed: css.class(dotBase, { backgroundColor: 'danger' }),
  pending: css.class(dotBase, { backgroundColor: 'warning' }),
}

const stepMarks = {
  done: css.class({ color: 'success-ink' }),
  todo: css.class({ color: 'fg-muted' }),
  unavailable: css.class({ color: 'fg-subtle' }),
  skipped: css.class({ color: 'fg-subtle' }),
}

const pillBase = { paddingBlock: 0, $raw: { paddingInline: '7px' }, borderRadius: 'xs', fontSize: '2xs', fontWeight: 'medium' } as const

const pills = {
  live: css.class(pillBase, { backgroundColor: 'success-subtle', color: 'success-ink' }),
  other: css.class(pillBase, { backgroundColor: 'bg-muted', color: 'fg-muted' }),
}

const styles = {
  toolbar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  search: css.class(fieldBase, { flex: 1, width: 'auto', minWidth: '160px' }),
  field: css.class(fieldBase),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 1,
    paddingInline: 1.5,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  open: css.class({
    display: 'flex',
    flex: 1,
    alignItems: 'center',
    gap: 1.25,
    minWidth: 0,
    minHeight: '32px',
    padding: 0,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
  }),
  text: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, gap: 0.25 }),
  name: css.class({ fontSize: 'md', fontWeight: 'medium' }),
  meta: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  switch: css.class({
    width: '18px',
    height: '18px',
    margin: 0,
    accentColor: 'accent',
    cursor: 'pointer',
    phone: { width: '24px', height: '24px' },
  }),
  // The check is 24 px on a phone; the label around it is the 44 px target a thumb hits (DESIGN.md, Phone 2). The
  // row's own button opens the plugin's details, so without this the switch was a 24 px square in a 60 px row.
  switchTarget: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    phone: { minWidth: '44px', minHeight: '44px' },
  }),
  // The phone's 44 px thumb target around the 32 px square (DESIGN.md, Phone 2).
  rowAction: css.class({ flex: 'none', phone: { minWidth: '44px', minHeight: '44px' } }),
  // Linear's and Raycast's filter bar: the two segmented switches side by side at their own height, the tag chips on a
  // row of their own under them (owner round 28: the switches stretched to the chips' height as two grey slabs).
  filters: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 1 }),
  segments: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  // One quiet chip per tag (GitHub's topics at DSH's scale): 4 px corners, the chosen one outlined, never colour alone.
  // A phone scrolls the row sideways instead of stacking it four chips deep above the list.
  tags: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    gap: 0.5,
    phone: { flexWrap: 'nowrap', overflowX: 'auto', scrollbarWidth: 'none', marginInline: -1, paddingInline: 1 },
  }),
  tag: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    flex: 'none',
    minHeight: '26px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    '&[aria-pressed="true"]': { borderColor: 'fg', color: 'fg', backgroundColor: 'bg-muted' },
    phone: { minHeight: '44px' },
  }),
  groups: css.class({ display: 'flex', flexDirection: 'column', gap: 2 }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, margin: 0 }),
  groupTitle: css.class({ display: 'flex', alignItems: 'baseline', gap: 0.75, margin: 0, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  groupCount: css.class({ fontVariantNumeric: 'tabular-nums', fontWeight: 'normal' }),
  sheet: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  sheetHead: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  sheetTitle: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  facts: css.class({
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: 2,
    rowGap: 0.5,
    margin: 0,
    fontSize: 'sm',
    '& dt': { color: 'fg-muted' },
    '& dd': { margin: 0, overflowWrap: 'anywhere' },
  }),
  mono: css.class({ fontFamily: 'mono', fontSize: 'xs' }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0 }),
  sectionTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  steps: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, margin: 0, padding: 0, listStyle: 'none', fontSize: 'sm' }),
  formRow: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  label: css.class({ fontFamily: 'mono', fontSize: 'sm' }),
  installPanel: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  warning: css.class({ margin: 0, color: 'danger-ink', fontSize: 'sm' }),
  backIcon: css.class({ transform: 'rotate(180deg)' }),
  packText: css.class({ display: 'flex', flex: 1, flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  planList: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
  }),
}

const statusWords = {
  enabled: 'On',
  'settings-only': 'Settings only',
  disabled: 'Off',
  failed: 'Failed',
  pending: 'Pending',
} satisfies Readonly<Record<PluginSummary['status'], string>>

/** The web UI cannot turn off a plugin that serves it: the page would go with it (owner r26 #6). */
const hostsThisPage = (plugin: PluginSummary) => plugin.hosts.includes('web')

/** Hot plugins are files, a core plugin cannot be turned off, and one that serves this page is turned off elsewhere: their switch is read-only. */
const canToggle = (plugin: PluginSummary) => plugin.kind !== 'hot' && !plugin.core && !hostsThisPage(plugin)

/** Why a switch is read-only, said on hover instead of a refusal after the click (JetBrains' disabled checkbox). */
const lockedReason = (plugin: PluginSummary) => {
  if (plugin.core) return `${plugin.name} is part of NOTREcode's core and stays on`
  if (hostsThisPage(plugin)) return `${plugin.name} serves this page: turn it off from a terminal with ${disableCommand(plugin.id)}`
  return plugin.kind === 'hot' ? 'A plugin file: move it out of the plugin directory to unload it' : ''
}

/** `3 plugins · 1 agent · 2 skills`: what a pack holds, by kind. */
const contentsLine = (pack: PackSummary) =>
  (
    [
      [pack.contents.plugins.length, 'plugin'],
      [pack.contents.agents.length, 'agent'],
      [pack.contents.skills.length, 'skill'],
      [pack.contents.triggers.length, 'trigger'],
      [pack.contents.mcpServers.length, 'MCP server'],
      [pack.contents.prompts.length, 'prompt'],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, word]) => `${count} ${word}${count === 1 ? '' : 's'}`)
    .join(' · ')

const planMarks = { add: '+', change: '~', unchanged: '=', remove: '−', skip: '!' } satisfies Readonly<Record<PackPlan['items'][number]['action'], string>>

/** The page's request, read at mount: the Plugins panel's empty list asks the install form to open (`plugin-manager.ts`). */
const PluginManagerProps = Schema.Struct({
  openInstall: Schema.optionalKey(Schema.Boolean),
  /** A plugin to turn off as the manager opens (`page.plugins.disable`): the same impact dialog and Undo as its switch. */
  disable: Schema.optionalKey(Schema.String),
})
type PluginManagerProps = typeof PluginManagerProps.Type

const PluginManagerDef = Html.component({
  name: 'PluginManager',
  props: PluginManagerProps,
  model: PluginManagerModel,
  message: PluginManagerMessage,
  events: PluginManagerEvents,
})

const switchView = PluginManagerDef.fragment((h, model: PluginManagerModel, plugin: PluginSummary) =>
  h.label.class(styles.switchTarget).children(
    h.input
      .attr('type', 'checkbox')
      .attr('role', 'switch')
      .attr('id', `plugin-toggle-${plugin.id}`)
      .attr('aria-label', `${plugin.status === 'disabled' ? 'Enable' : 'Disable'} ${plugin.name}`)
      .class(styles.switch)
      .checked(plugin.status !== 'disabled')
      .disabled(model.busy || !canToggle(plugin))
      .attr('data-tip', lockedReason(plugin))
      .on('click', () => PluginManagerMessage.Toggled({ id: plugin.id, enabled: plugin.status === 'disabled' })),
  ),
)

const rowView = PluginManagerDef.fragment((h, model: PluginManagerModel, plugin: PluginSummary) =>
  h.li
    .key(plugin.id)
    .class(styles.row)
    .attr('data-plugin', plugin.id)
    .attr('data-status', plugin.status)
    .children(
      h.button
        .attr('type', 'button')
        .class(styles.open)
        .attr('aria-label', `${plugin.name} details`)
        .on('click', () => PluginManagerMessage.Opened({ id: plugin.id }))
        .children(
          h.span.class(dots[plugin.status]).attr('data-tip', statusWords[plugin.status]),
          h.span
            .class(styles.text)
            .children(
              h.span.class(styles.name).children(plugin.name),
              h.span
                .class(classes(styles.meta, truncate))
                .children(
                  [
                    plugin.kind === 'builtin' ? '' : plugin.kind,
                    plugin.version ?? '',
                    statusWords[plugin.status],
                    plugin.missing.length > 0 ? `needs ${plugin.missing.map(each => each.id).join(', ')}` : '',
                    plugin.status === 'failed' ? (plugin.diagnostics[0] ?? 'not serving') : '',
                    plugin.onboarding > 0 ? 'setup pending' : '',
                    plugin.description,
                  ]
                    .filter(part => part !== '')
                    .join(' · '),
                ),
            ),
        ),
      plugin.configurable
        ? Button(h, { props: { type: 'button' }, onPress: PluginManagerMessage.Opened({ id: plugin.id }) })
            .attr('id', `plugin-settings-${plugin.id}`)
            .attr('aria-label', `${plugin.name} settings`)
            .attr('data-tip', 'Settings')
            .class(classes(buttonClasses.icon, styles.rowAction))
            .children(h.span.class(iconMasks.settings))
        : [],
      switchView(h, model, plugin),
    ),
)

const installView = PluginManagerDef.fragment((h, model: PluginManagerModel) =>
  model.installOpen
    ? h.div
        .attr('id', 'plugin-install')
        .class(styles.installPanel)
        .attr('role', 'group')
        .attr('aria-label', 'Install a plugin')
        .children(
          h.input
            .attr('type', 'text')
            .attr('id', 'plugin-install-source')
            .attr('aria-label', 'Plugin source')
            .attr('placeholder', 'Directory, git URL (#ref) or npm:package')
            .class(styles.field)
            .value(model.installSource)
            .on('input', ({ value }) => PluginManagerMessage.SourceTyped({ value })),
          h.input
            .attr('type', 'text')
            .attr('id', 'plugin-install-path')
            .attr('aria-label', 'Subdirectory')
            .attr('placeholder', 'Subdirectory (optional)')
            .class(styles.field)
            .value(model.installPath)
            .on('input', ({ value }) => PluginManagerMessage.PathTyped({ value })),
          model.installGrant.length === 0
            ? []
            : h.div
                .attr('id', 'plugin-install-permissions')
                .class(styles.formRow)
                .children(
                  h.p.class(styles.sectionTitle).children('It asks for'),
                  h.ul.class(styles.steps).children(model.installGrant.map(token => h.li.class(styles.label).attr('data-permission', token).children(token))),
                ),
          h.div.class(styles.toolbar).children(
            model.installGrant.length === 0
              ? Button(h, {
                  props: { type: 'button', disabled: model.busy || model.installSource.trim() === '' },
                  onPress: PluginManagerMessage.Install(),
                })
                  .attr('id', 'plugin-install-submit')
                  .class(buttonClasses.primarySm)
                  .children(model.busy ? 'Installing…' : 'Install')
              : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PluginManagerMessage.GrantInstall() })
                  .attr('id', 'plugin-install-grant')
                  .class(buttonClasses.primarySm)
                  .children(model.busy ? 'Installing…' : 'Grant and install'),
            Button(h, { props: { type: 'button' }, onPress: PluginManagerMessage.ClosedInstall() })
              .attr('id', 'plugin-install-cancel')
              .class(buttonClasses.secondarySm)
              .children('Cancel'),
          ),
          errorView(h, model),
        )
    : h.div.attr('id', 'plugin-install').attr('hidden', ''),
)

/**
 * Why the last action failed, drawn where the action was: inside the install form while it is open, at the top of the
 * list otherwise. The end of the section is below every plugin row and the packs, where nobody who just pressed a
 * button is looking.
 */
const errorView = PluginManagerDef.fragment((h, model: PluginManagerModel) =>
  model.error === ''
    ? h.p.attr('id', 'plugin-error').attr('hidden', '')
    : h.p.attr('id', 'plugin-error').class(inlineError).attr('role', 'alert').children(model.error),
)

const planView = PluginManagerDef.fragment((h, model: PluginManagerModel, plan: PackPlan) =>
  h.div
    .attr('id', 'pack-plan')
    .class(styles.installPanel)
    .attr('role', 'group')
    .attr('aria-label', `Preview of pack ${plan.pack}`)
    .attr('data-pack', plan.pack)
    .children(
      h.p
        .class(styles.sectionTitle)
        .children(
          `${plan.installed ? 'Update' : 'Install'} ${plan.origin === 'claude-code' ? 'Claude Code plugin' : 'pack'} ${plan.pack}${plan.version === null ? '' : `@${plan.version}`}`,
        ),
      h.ul.class(styles.planList).children(
        plan.items.map(item =>
          h.li
            .attr('data-item', `${item.kind}:${item.id}`)
            .attr('data-action', item.action)
            .children(
              h.span
                .class(item.action === 'skip' ? styles.warning : item.action === 'unchanged' ? stepMarks.unavailable : stepMarks.done)
                .children(`${planMarks[item.action]} `),
              item.detail,
              item.reason === null ? [] : h.span.class(styles.meta).children(` — ${item.reason}`),
            ),
        ),
      ),
      plan.unmapped.length === 0 ? [] : h.p.class(styles.sectionTitle).children(`Not mapped (${plan.unmapped.length})`),
      plan.unmapped.length === 0
        ? []
        : h.ul
            .attr('id', 'pack-unmapped')
            .class(styles.planList)
            .children(
              plan.unmapped.map(each =>
                h.li
                  .attr('data-part', each.part)
                  .children(h.span.class(styles.mono).children(each.part), h.span.class(styles.meta).children(` — ${each.reason}`)),
              ),
            ),
      plan.warnings.map(warning => h.p.class(styles.warning).children(warning)),
      h.div.class(styles.toolbar).children(
        Button(h, {
          props: { type: 'button', disabled: model.busy || plan.items.every(item => item.action === 'unchanged' || item.action === 'skip') },
          onPress: PluginManagerMessage.ApplyPack(),
        })
          .attr('id', 'pack-apply')
          .class(buttonClasses.primarySm)
          .children(model.busy ? 'Applying…' : plan.installed ? 'Update' : 'Install'),
        Button(h, { props: { type: 'button' }, onPress: PluginManagerMessage.ClosedPlan() })
          .attr('id', 'pack-plan-cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    ),
)

const packActions = PluginManagerDef.fragment((h, model: PluginManagerModel, pack: PackSummary) =>
  h.div.class(styles.toolbar).children(
    pack.installed === null
      ? Button(h, {
          props: { type: 'button', disabled: model.busy || pack.applied },
          onPress: PluginManagerMessage.PreviewPack({ name: pack.name, source: '', update: false }),
        })
          .attr('id', `pack-preview-${pack.name}`)
          .attr('aria-label', `Preview pack ${pack.name}`)
          .class(buttonClasses.secondarySm)
          .children(pack.applied ? 'Applied' : 'Preview')
      : [
          Button(h, {
            props: { type: 'button', disabled: model.busy },
            onPress: PluginManagerMessage.PreviewPack({ name: pack.name, source: '', update: true }),
          })
            .attr('id', `pack-update-${pack.name}`)
            .attr('aria-label', `Check pack ${pack.name} for updates`)
            .class(buttonClasses.secondarySm)
            .children('Update'),
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PluginManagerMessage.ClickedRemovePack({ name: pack.name }) })
            .attr('id', `pack-remove-${pack.name}`)
            .attr('aria-label', `Remove pack ${pack.name}`)
            .class(buttonClasses.secondarySm)
            .children('Remove'),
        ],
  ),
)

const packsView = PluginManagerDef.fragment((h, model: PluginManagerModel) =>
  h.section
    .attr('id', 'plugin-packs')
    .class(styles.section)
    .children(
      h.h3.class(styles.sectionTitle).children('Packs'),
      h.div.class(styles.toolbar).children(
        h.input
          .attr('type', 'text')
          .attr('id', 'pack-source')
          .attr('aria-label', 'Pack source')
          .attr('placeholder', 'Pack folder, Claude Code plugin or git URL')
          .class(styles.search)
          .value(model.packSource)
          .on('input', ({ value }) => PluginManagerMessage.PackSourceTyped({ value })),
        Button(h, {
          props: { type: 'button', disabled: model.busy || model.packSource.trim() === '' },
          onPress: PluginManagerMessage.PreviewPack({ name: '', source: model.packSource.trim(), update: false }),
        })
          .attr('id', 'pack-source-preview')
          .class(buttonClasses.secondarySm)
          .children('Preview'),
      ),
      model.packPlan === null ? [] : planView(h, model, model.packPlan),
      h.ul.class(styles.list).children(
        model.packs.map(pack =>
          h.li
            .key(pack.name)
            .class(styles.row)
            .attr('data-pack', pack.name)
            .attr('data-installed', String(pack.installed !== null))
            .children(
              h.span
                .class(styles.packText)
                .children(
                  h.span.class(styles.name).children(pack.name, pack.version === null ? '' : `@${pack.version}`, pack.applied ? ' ✓' : ''),
                  h.span
                    .class(classes(styles.meta, truncate))
                    .children([contentsLine(pack), pack.origin, pack.description].filter(part => part !== '').join(' · ')),
                ),
              packActions(h, model, pack),
            ),
        ),
      ),
    ),
)

const filtersView = PluginManagerDef.fragment((h, model: PluginManagerModel) => {
  const counts = PluginGroups.counts(model.plugins, model)
  const builtins = model.plugins.filter(plugin => plugin.kind === 'builtin').length
  const segment = <A extends string>(group: string, value: A, label: string, count: number, pressed: boolean, message: PluginManagerMessage) =>
    h.button
      .key(value)
      .attr('type', 'button')
      .attr('id', `plugin-${group}-${value}`)
      .attr('aria-pressed', String(pressed))
      .class(segmented.segment)
      .on('click', () => message)
      .children(label, h.span.class(segmented.count).children(String(count)))
  return h.div.class(styles.filters).children(
    h.div
      .class(styles.segments)
      .attr('id', 'plugin-segments')
      .children(
        h.div
          .class(segmented.track)
          .attr('role', 'group')
          .attr('aria-label', 'Where plugins come from')
          .children(
            segment('from', 'all', 'All', model.plugins.length, model.origin === 'all', PluginManagerMessage.ChoseOrigin({ origin: 'all' })),
            segment('from', 'builtin', 'Built-in', builtins, model.origin === 'builtin', PluginManagerMessage.ChoseOrigin({ origin: 'builtin' })),
            segment(
              'from',
              'installed',
              'Installed',
              model.plugins.length - builtins,
              model.origin === 'installed',
              PluginManagerMessage.ChoseOrigin({ origin: 'installed' }),
            ),
          ),
        h.div
          .class(segmented.track)
          .attr('role', 'group')
          .attr('aria-label', 'Plugin status')
          .children(
            segment('status', 'all', 'All', counts.all, model.status === 'all', PluginManagerMessage.ChoseStatus({ status: 'all' })),
            segment('status', 'on', 'On', counts.on, model.status === 'on', PluginManagerMessage.ChoseStatus({ status: 'on' })),
            segment('status', 'off', 'Off', counts.off, model.status === 'off', PluginManagerMessage.ChoseStatus({ status: 'off' })),
            segment(
              'status',
              'attention',
              'Needs attention',
              counts.attention,
              model.status === 'attention',
              PluginManagerMessage.ChoseStatus({ status: 'attention' }),
            ),
          ),
      ),
    tagsView(h, model),
  )
})

/** VS Code's `@category:` and GitHub's topic chips: one chip per tag some plugin carries, with how many it keeps; one at a time. */
const tagsView = PluginManagerDef.fragment((h, model: PluginManagerModel) => {
  const tags = PluginGroups.tagCounts(model.plugins, model)
  return tags.length === 0
    ? h.div.attr('hidden', '')
    : h.div
        .class(styles.tags)
        .attr('role', 'group')
        .attr('aria-label', 'Plugin tags')
        .attr('id', 'plugin-tags')
        .children(
          tags.map(entry =>
            h.button
              .key(entry.tag)
              .attr('type', 'button')
              .attr('id', `plugin-tag-${entry.tag}`)
              .attr('aria-pressed', String(model.tag === entry.tag))
              .class(styles.tag)
              .on('click', () => PluginManagerMessage.ChoseTag({ tag: model.tag === entry.tag ? 'all' : entry.tag }))
              .children(pluginTagTitles[entry.tag], h.span.class(segmented.count).children(String(entry.count))),
          ),
        )
})

/**
 * What the last disable left to do (other plugins' follow-ups, each with its command) and its Undo, at the top of the
 * list where the switch was pressed, never under the last of a hundred rows.
 */
const followUpsView = PluginManagerDef.fragment((h, model: PluginManagerModel) =>
  model.followUps.length === 0 && model.undo.length === 0
    ? h.div.attr('id', 'plugin-follow-ups').attr('hidden', '')
    : h.div
        .attr('id', 'plugin-follow-ups')
        .class(styles.installPanel)
        .attr('role', 'status')
        .children(
          h.p.class(classes(settingsNote, styles.mono)).children(model.notice),
          h.ul
            .class(styles.steps)
            .children(
              model.followUps.map(followUp =>
                h.li
                  .key(`${followUp.plugin}:${followUp.next}`)
                  .attr('data-follow-up', followUp.plugin)
                  .children(followUp.message, h.code.class(styles.mono).children(followUp.next)),
              ),
            ),
          model.undo.length === 0
            ? h.span.attr('hidden', '')
            : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PluginManagerMessage.Undo() })
                .attr('id', 'plugin-undo')
                .class(buttonClasses.secondarySm)
                .children(`Undo · turn ${model.undo.join(', ')} back on`),
        ),
)

const listView = PluginManagerDef.fragment((h, model: PluginManagerModel) => {
  const visible = PluginGroups.visible(model.plugins, model)
  const on = model.plugins.filter(PluginGroups.isOn).length
  const failed = model.plugins.filter(plugin => plugin.status === 'failed').length
  return [
    SaveTargets.view(h, {
      id: 'plugin',
      saveTo: model.saveTo,
      profile: model.profile,
      draft: model.profileDraft,
      error: model.profileError,
      onPick: target => PluginManagerMessage.ChoseTarget({ target }),
      onDraft: name => PluginManagerMessage.ProfileDrafted({ name }),
      onCreate: PluginManagerMessage.CreateProfileAsked(),
    }),
    h.div.class(styles.toolbar).children(
      h.input
        .attr('type', 'search')
        .attr('id', 'plugin-search')
        .attr('aria-label', 'Search plugins')
        .attr('placeholder', 'Search plugins')
        .class(styles.search)
        .value(model.query)
        .on('input', ({ value }) => PluginManagerMessage.Typed({ value })),
      Button(h, { props: { type: 'button' }, onPress: PluginManagerMessage.OpenedInstall() })
        .attr('id', 'plugin-install-open')
        .class(buttonClasses.secondarySm)
        .children(h.span.class(iconMasks.plus), 'Install'),
    ),
    installView(h, model),
    followUpsView(h, model),
    filtersView(h, model),
    h.p
      .attr('id', 'plugin-count')
      .class(settingsNote)
      .attr('aria-live', 'polite')
      .children(
        `${on} of ${model.plugins.length} on${failed > 0 ? ` · ${failed} not serving` : ''}${visible.length === model.plugins.length ? '' : ` · ${visible.length} shown`}`,
      ),
    visible.length === 0 && model.plugins.length > 0
      ? h.p.attr('id', 'plugin-empty').class(settingsNote).children('No plugin matches.')
      : h.div
          .attr('id', 'plugin-list')
          .class(styles.groups)
          .children(
            PluginGroups.group(visible).map(group =>
              h.section
                .key(group.area)
                .class(styles.group)
                .attr('data-area', group.area)
                .attr('aria-labelledby', `plugin-area-${group.area}`)
                .children(
                  h.h3
                    .attr('id', `plugin-area-${group.area}`)
                    .class(styles.groupTitle)
                    .children(group.title, ' ', h.span.class(styles.groupCount).children(`${group.on}/${group.total}`)),
                  h.ul.class(styles.list).children(group.plugins.map(plugin => rowView(h, model, plugin))),
                ),
            ),
          ),
    packsView(h, model),
  ]
})

/** The serving version has nothing to go back to; any other offers the revert. */
const versionActions = PluginManagerDef.fragment((h, model: PluginManagerModel, entry: HistoryEntry) =>
  entry.status === 'active'
    ? h.span.class(styles.meta).children('Serving')
    : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PluginManagerMessage.ClickedRevert({ to: entry.id }) })
        .attr('id', `plugin-revert-${entry.id}`)
        .attr('aria-label', `Revert to version ${entry.id}`)
        .class(buttonClasses.secondarySm)
        .children('Revert'),
)

/**
 * One recorded version of the plugin's file: its content, when it was tried, what became of it, and the revert to it —
 * which asks first, because reverting changes what every caller of the plugin's operations gets.
 */
const versionRow = PluginManagerDef.fragment((h, model: PluginManagerModel, file: string, entry: HistoryEntry) => {
  const content = entry.files[file] ?? ''
  return h.li
    .key(String(entry.id))
    .class(styles.row)
    .attr('data-version', String(entry.id))
    .attr('data-status', entry.status)
    .children(
      h.span
        .class(styles.text)
        .children(
          h.span
            .class(styles.name)
            .children(
              `Version ${entry.id}`,
              h.span.class(entry.status === 'active' ? pills.live : pills.other).children(PluginVersions.versionWords[entry.status]),
            ),
          h.span
            .class(classes(styles.meta, truncate))
            .children([content.slice(0, 7), PluginVersions.whenText(entry.at), entry.reason ?? ''].filter(part => part !== '').join(' · ')),
        ),
      versionActions(h, model, entry),
    )
})

const versionsView = PluginManagerDef.fragment((h, model: PluginManagerModel, detail: PluginDetail) => {
  const file = PluginVersions.fileOfPlugin(model.versions, detail.version)
  const versions = PluginVersions.versionsOf(model.versions, file)
  return h.section
    .attr('id', 'plugin-versions')
    .class(styles.section)
    .children(
      h.h3.class(styles.sectionTitle).children('Versions'),
      versions.length === 0
        ? h.p
            .attr('id', 'plugin-versions-empty')
            .class(settingsNote)
            .children('No versions recorded: this installation keeps them for plugin files, and this plugin is not one.')
        : h.ul.class(styles.list).children(versions.map(entry => versionRow(h, model, file, entry))),
    )
})

const sheetView = PluginManagerDef.fragment((h, model: PluginManagerModel) => {
  const detail = model.detail
  const back = Button(h, { props: { type: 'button' }, onPress: PluginManagerMessage.Closed() })
    .attr('id', 'plugin-back')
    .class(buttonClasses.ghostSm)
    .children(h.span.class(classes(iconMasks.chevron, styles.backIcon)), 'Back to plugins')
  if (detail === null) return h.div.class(styles.sheetHead).children(back, h.span.class(settingsNote).children('Loading…'))
  const facts: ReadonlyArray<readonly [string, string]> = [
    ['Status', statusWords[detail.status]],
    ['Kind', detail.kind],
    ['Version', detail.version ?? '—'],
    ['Source', detail.source],
    ...(detail.lock === null ? [] : [['Integrity', detail.lock.integrity.slice(0, 23)] as const]),
    ...(detail.exposes.length === 0 ? [] : [['Exposes', detail.exposes.join(', ')] as const]),
    ...(detail.calls.length === 0 ? [] : [['Calls', detail.calls.join(', ')] as const]),
    ...(detail.permissions.length === 0 ? [] : [['Uses', detail.permissions.join(', ')] as const]),
    ...(detail.requires.length === 0 ? [] : [['Requires', detail.requires.join(', ')] as const]),
  ]
  return h.div
    .attr('id', 'plugin-sheet')
    .class(styles.sheet)
    .attr('data-plugin', detail.id)
    .children(
      h.div.class(styles.sheetHead).children(
        back,
        h.span.class(dots[detail.status]),
        h.h3.attr('id', 'plugin-sheet-title').class(styles.sheetTitle).children(detail.name),
        h.span.class(styles.toolbar).children(
          Button(h, { props: { type: 'button' }, onPress: PluginManagerMessage.OpenedAsPanel({ id: detail.id }) })
            .attr('id', 'plugin-open-panel')
            .attr('aria-label', `Open ${detail.name} in a panel`)
            .attr('data-tip', 'Open in a panel')
            .class(buttonClasses.icon)
            .children(h.span.class(iconMasks.expand)),
          switchView(h, model, detail),
        ),
      ),
      detail.description === '' ? [] : h.p.class(settingsNote).children(detail.description),
      h.dl
        .class(styles.facts)
        .children(
          facts.flatMap(([term, value]) => [
            h.dt.children(term),
            h.dd.class(term === 'Exposes' || term === 'Calls' || term === 'Integrity' ? styles.mono : '').children(value),
          ]),
        ),
      detail.missing.map(requirement => h.p.class(styles.warning).attr('role', 'alert').children(`Needs ${requirement.id}: ${requirement.fix}`)),
      detail.diagnostics.map(line => h.p.class(styles.warning).children(line)),
      versionsView(h, model, detail),
      detail.steps.length === 0
        ? []
        : h.section
            .attr('id', 'plugin-steps')
            .class(styles.section)
            .children(
              h.h3.class(styles.sectionTitle).children('Setup'),
              h.ul.class(styles.steps).children(
                detail.steps.map(step =>
                  h.li
                    .attr('data-step', step.id)
                    .attr('data-status', step.status)
                    .children(
                      h.span.class(stepMarks[step.status]).children(step.status === 'done' ? '✓ ' : '○ '),
                      step.title,
                      step.status === 'done' ? '' : ` — ${step.hint}`,
                    ),
                ),
              ),
            ),
      !detail.configurable
        ? []
        : h.section
            .attr('id', 'plugin-config')
            .class(styles.section)
            .children(h.h3.class(styles.sectionTitle).children('Settings'), pluginSettings(h, { plugin: detail.id, key: `plugin-config:${detail.id}` })),
      detail.kind === 'installed'
        ? h.div.class(styles.toolbar).children(
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PluginManagerMessage.ClickedRemove() })
              .attr('id', 'plugin-remove')
              .class(buttonClasses.secondarySm)
              .children('Remove plugin'),
          )
        : [],
    )
})

export const PluginManagerNoDeps = PluginManagerDef.make({
  init: $ => {
    const opened = PageUrl.read().plugin
    return $.set({
      plugins: [],
      packs: [],
      query: PageUrl.read().pluginsQ,
      origin: PageUrl.read().pluginsFrom,
      status: PageUrl.read().pluginsStatus,
      tag: PluginGroups.tagOf(PageUrl.read().pluginsTag),
      selected: opened,
      detail: null,
      versions: [],
      installOpen: $.props.openInstall ?? false,
      installSource: '',
      installPath: '',
      installGrant: [],
      packPlan: null,
      packTarget: { name: '', source: '', update: false },
      packSource: '',
      busy: true,
      notice: '',
      followUps: [],
      undo: [],
      error: '',
      saveTo: 'auto',
      profile: null,
      profileDraft: null,
      profileError: '',
    }).run(
      LoadPlugins.make(),
      ...(opened === '' ? [] : [LoadPluginDetail.make({ id: opened })]),
      ...($.props.disable === undefined || $.props.disable === '' ? [] : [LoadImpact.make({ id: $.props.disable })]),
    )
  },
  update: {
    Loaded: ($, { plugins, packs, profile }) => $.evolve({ plugins, packs, busy: false, profile: profile === undefined ? $.model.profile : profile }),
    ChoseTarget: ($, { target }) => $.evolve({ saveTo: target }),
    ProfileDrafted: ($, { name }) => $.evolve({ profileDraft: name, profileError: '' }),
    CreateProfileAsked: $ =>
      $.model.profileDraft === null || $.model.profileDraft.trim() === ''
        ? $
        : $.run(CreatePluginsProfile.make({ name: $.model.profileDraft.trim(), from: $.model.profile })),
    ProfileCreated: ($, { error }) =>
      error === '' ? $.evolve({ profileDraft: null, profileError: '', saveTo: 'auto' }).run(LoadPlugins.make()) : $.evolve({ profileError: error }),
    Typed: ($, { value }) => {
      PageUrl.write({ pluginsQ: value.trim() === '' ? null : value })
      return $.evolve({ query: value })
    },
    /** The address bar moved (Back or Forward): the search and the open sheet are the ones it names now. */
    OpenedByUrl: ($, { query, id, origin, status, tag }) => {
      const next = $.evolve({ query, origin, status, tag, selected: id, detail: null, error: '' })
      return id === '' ? next : next.run(LoadPluginDetail.make({ id }))
    },
    ChoseOrigin: ($, { origin }) => {
      PageUrl.write({ pluginsFrom: origin === 'all' ? null : origin })
      return $.evolve({ origin })
    },
    ChoseTag: ($, { tag }) => {
      PageUrl.write({ pluginsTag: tag === 'all' ? null : tag })
      return $.evolve({ tag })
    },
    ChoseStatus: ($, { status }) => {
      PageUrl.write({ pluginsStatus: status === 'all' ? null : status })
      return $.evolve({ status })
    },
    // Turning on acts at once; turning off reads what goes with it first (D5), so the switch never fails silently.
    Toggled: ($, { id, enabled }) =>
      $.evolve({ busy: true, error: '' }).run(
        enabled ? SetPluginEnabled.make({ id, enabled, open: $.model.selected, withDependents: false, scope: switchScope($.model) }) : LoadImpact.make({ id }),
      ),
    ReceivedImpact: ($, { impact }) =>
      impact.turnsOff.length === 0
        ? $.run(SetPluginEnabled.make({ id: impact.id, enabled: false, open: $.model.selected, withDependents: false, scope: switchScope($.model) }))
        : $.evolve({ busy: false }).run(AskDisable.make({ id: impact.id, turnsOff: impact.turnsOff, degrades: impact.degrades, ui: impact.ui.length })),
    ConfirmedDisable: ($, { id }) =>
      $.evolve({ busy: true, error: '' }).run(
        SetPluginEnabled.make({ id, enabled: false, open: $.model.selected, withDependents: true, scope: switchScope($.model) }),
      ),
    Disabled: ($, { notice, open, followUps, undo }) =>
      $.evolve({ busy: false, notice, followUps, undo, error: '', selected: open !== '' && $.model.selected !== '' ? open : $.model.selected }).run(
        LoadPlugins.make(),
        ...(open !== '' && $.model.selected !== '' ? [LoadPluginDetail.make({ id: open })] : []),
      ),
    Undo: $ =>
      $.model.undo.length === 0 ? $ : $.evolve({ busy: true, error: '' }).run(EnablePlugins.make({ ids: $.model.undo, scope: switchScope($.model) })),
    Opened: ($, { id }) => {
      PageUrl.write({ plugin: id === '' ? null : id }, 'push')
      return $.evolve({ selected: id, detail: null, error: '' }).run(LoadPluginDetail.make({ id }))
    },
    ReceivedDetail: ($, { detail }) => {
      if ($.model.selected !== detail.id) return $
      const next = $.evolve({ detail, busy: false })
      // Versions are recorded for plugin files, so a hot plugin is the only one with any to read.
      return detail.kind === 'hot' ? next.run(LoadPluginVersions.make()) : next
    },
    LoadedVersions: ($, { entries }) => $.evolve({ versions: entries }),
    // The plugin moves to its panel, so Settings reopens on its list rather than the sheet it left (phone and desktop alike).
    OpenedAsPanel: ($, { id }) => {
      PageUrl.write({ plugin: null }, 'replace')
      return $.evolve({ selected: '', detail: null }).emit(PluginManagerEvents.OpenPanel({ kind: 'plugin', params: { plugin: id } }))
    },
    Closed: $ => {
      PageUrl.write({ plugin: null }, 'replace')
      return $.evolve({ selected: '', detail: null })
    },
    OpenedInstall: $ => $.evolve({ installOpen: true, error: '' }),
    ClosedInstall: $ => $.evolve({ installOpen: false, installGrant: [] }).emit(PluginManagerEvents.InstallClosed()),
    SourceTyped: ($, { value }) => $.evolve({ installSource: value, installGrant: [] }),
    PathTyped: ($, { value }) => $.evolve({ installPath: value, installGrant: [] }),
    Install: $ =>
      $.model.installSource.trim() === ''
        ? $
        : $.evolve({ busy: true, error: '' }).run(InstallPlugin.make({ source: $.model.installSource.trim(), path: $.model.installPath.trim(), grant: [] })),
    AskedGrant: ($, { missing }) => $.evolve({ busy: false, installGrant: missing }),
    GrantInstall: $ =>
      $.evolve({ busy: true, error: '' }).run(
        InstallPlugin.make({ source: $.model.installSource.trim(), path: $.model.installPath.trim(), grant: $.model.installGrant }),
      ),
    ClickedRevert: ($, { to }) => {
      const detail = $.model.detail
      const entry = $.model.versions.find(version => version.id === to)
      if (detail === null || entry === undefined) return $
      const also = PluginVersions.revertScopeText($.model.versions, PluginVersions.fileOfPlugin($.model.versions, detail.version), entry)
      return $.evolve({ error: '' }).run(AskRevert.make({ id: detail.id, to, also }))
    },
    ClickedRemove: $ => ($.model.detail === null ? $ : $.evolve({ error: '' }).run(AskRemovePlugin.make({ id: $.model.detail.id }))),
    ClickedRemovePack: ($, { name }) => $.evolve({ error: '' }).run(AskRemovePack.make({ name })),
    DeclinedConfirm: $ => $,
    Revert: ($, { to }) =>
      $.model.detail === null ? $ : $.evolve({ busy: true, error: '' }).run(RevertPluginVersion.make({ id: $.model.detail.id, to, restoreFiles: true })),
    Remove: $ => ($.model.detail === null ? $ : $.evolve({ busy: true }).run(RemovePlugin.make({ id: $.model.detail.id }))),
    PreviewPack: ($, { name, source, update }) => $.evolve({ busy: true, error: '' }).run(PreviewPack.make({ name, source, update })),
    ReceivedPlan: ($, { plan, name, source, update }) => $.evolve({ busy: false, packPlan: plan, packTarget: { name, source, update } }),
    ClosedPlan: $ => $.evolve({ packPlan: null }),
    PackSourceTyped: ($, { value }) => $.evolve({ packSource: value }),
    ApplyPack: $ =>
      $.evolve({ busy: true }).run(
        ApplyPack.make({
          name: $.model.packTarget.name || ($.model.packPlan?.pack ?? ''),
          source: $.model.packTarget.source,
          update: $.model.packTarget.update,
        }),
      ),
    RemovePack: ($, { name }) => $.evolve({ busy: true }).run(RemovePack.make({ name })),
    Changed: ($, { notice, open }) => {
      // An open sheet stays open on its plugin; an install opens the new plugin's sheet (its setup steps); a list toggle stays on the list.
      const sheet = open !== '' && ($.model.selected !== '' || $.model.installOpen) ? open : ''
      const next = step($, {
        model: {
          ...$.model,
          notice,
          followUps: [],
          undo: [],
          error: '',
          installOpen: false,
          installSource: '',
          installPath: '',
          installGrant: [],
          packPlan: null,
          packSource: '',
          selected: sheet,
          detail: sheet === '' ? null : $.model.detail,
        },
        commands: [LoadPlugins.make(), ...(sheet === '' ? [] : [LoadPluginDetail.make({ id: sheet })])],
      })
      // An install the request opened finishes here: the page drops the request rather than opening the form again.
      return $.model.installOpen ? next.emit(PluginManagerEvents.InstallClosed()) : next
    },
    // A settings change in the open sheet is a new generation too: its setup steps read again.
    Reload: $ => $.run(LoadPlugins.make(), ...($.model.selected === '' ? [] : [LoadPluginDetail.make({ id: $.model.selected })])),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  subscriptions: () => [
    // The search and the open plugin's sheet are what a link carries, so Back and Forward are the same two choices.
    Subscription.make(
      'pluginUrl',
      PageUrl.changes.pipe(
        Stream.map(() => {
          const url = PageUrl.read()
          return PluginManagerMessage.OpenedByUrl({
            query: url.pluginsQ,
            id: url.plugin,
            origin: url.pluginsFrom,
            status: url.pluginsStatus,
            tag: PluginGroups.tagOf(url.pluginsTag),
          })
        }),
      ),
    ),
    // Another client (the CLI, an agent, a file edit picked up by the host) changing plugins is a new generation.
    Subscription.make(
      'generations',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
        Stream.drop(1),
        Stream.map(() => PluginManagerMessage.Reload()),
        Stream.catch(() => Stream.empty),
      ),
    ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'plugin-manager')
      .class(settingsPanel)
      .attr('aria-busy', String(model.busy))
      .children(
        // While the install form is open it draws the failure itself, beside the fields that were sent.
        model.installOpen ? [] : errorView(h, model),
        model.selected === '' ? listView(h, model) : sheetView(h, model),
        model.notice === ''
          ? h.p.attr('id', 'plugin-notice').attr('hidden', '')
          : h.p.attr('id', 'plugin-notice').class(classes(settingsNote, styles.mono)).attr('role', 'status').children(model.notice),
      ),
})

/** Settings › Plugins on Effect UI: its Commands read and write through the page's connection, provided by the island at mount. */
export const PluginManager = PluginManagerNoDeps.pipe(
  Component.provide([
    CreatePluginsProfile.layer,
    LoadImpact.layer,
    EnablePlugins.layer,
    AskDisable.layer.pipe(Layer.provide(PageDialog.layer)),
    LoadPlugins.layer,
    LoadPluginDetail.layer,
    LoadPluginVersions.layer,
    RevertPluginVersion.layer,
    SetPluginEnabled.layer,
    InstallPlugin.layer,
    RemovePlugin.layer,
    PreviewPack.layer,
    ApplyPack.layer,
    RemovePack.layer,
    AskRemovePack.layer.pipe(Layer.provide(PageDialog.layer)),
    AskRevert.layer.pipe(Layer.provide(PageDialog.layer)),
    AskRemovePlugin.layer.pipe(Layer.provide(PageDialog.layer)),
  ]),
)
