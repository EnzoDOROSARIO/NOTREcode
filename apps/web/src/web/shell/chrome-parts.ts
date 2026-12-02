import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { BudgetStatus, budgetsStatus } from '@maocode/budgets/contracts'
import { runsWatch } from '@maocode/runs/contracts'
import { Effect, Layer, Schema, Stream } from 'effect'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { PageUrl } from '../url-state.ts'
import { editable } from './key-sequence.ts'

/**
 * The shell's small children as parts of the Effect UI root (`plans/work/effect-ui-phase4.md` §6): the Foldkit wrappers
 * whose view is already an Effect UI component keep their Model and Message here, with the same tags, because the
 * page's commands and the ui-control snapshot read and send them. A wrapper with no state keeps an empty Model.
 */

export const EmptyModel = Schema.Struct({})

const Params = Schema.Record(Schema.String, Schema.Json)

export const ConfigMessage = UiSchema.TaggedEnum({ Load: {} })
export const PluginsMessage = UiSchema.TaggedEnum({ Install: {} })
export const UsageMessage = UiSchema.TaggedEnum({ StartThread: {} })
export const TracesMessage = UiSchema.TaggedEnum({ StartThread: {} })
export const AccountsMessage = UiSchema.TaggedEnum({ Mounted: {} })
export const HarnessesMessage = UiSchema.TaggedEnum({ Mounted: {} })
/** An island asks the shell to open the panel it names. */
export const IslandHostMessage = UiSchema.TaggedEnum({ OpenPanel: { kind: Schema.String, params: Params }, Loaded: {} })
export type IslandHostMessage = typeof IslandHostMessage.Type
export const ThreadListMessage = UiSchema.TaggedEnum({
  /** `newTab`: open beside the current thread (middle click, Ctrl/⌘+Enter) instead of in its panel. */
  Selected: { threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean },
  StartedNew: {},
  Archived: { threadId: Schema.String },
})
export type ThreadListMessage = typeof ThreadListMessage.Type

/** The Settings dialog: whether it is open; its id is the dialog element's. */
export const SettingsDialogModel = Schema.Struct({ id: Schema.String, isOpen: Schema.Boolean })
export type SettingsDialogModel = typeof SettingsDialogModel.Type
export const SettingsDialogMessage = UiSchema.TaggedEnum({ RequestedOpen: {}, RequestedClose: {} })
export type SettingsDialogMessage = typeof SettingsDialogMessage.Type

/** The plugin manager's one flag: the Plugins panel's empty list asked for the install form. */
export const PluginManagerModel = Schema.Struct({ installOpen: Schema.Boolean })
export type PluginManagerModel = typeof PluginManagerModel.Type
export const PluginManagerMessage = UiSchema.TaggedEnum({ Load: {}, InstallClosed: {} })
export type PluginManagerMessage = typeof PluginManagerMessage.Type

const pluginManagerUpdate = (model: PluginManagerModel, message: PluginManagerMessage): PluginManagerModel =>
  message._tag === 'InstallClosed' ? { installOpen: false } : model

/** The `?` sheet: open or not; its list and component load on the first open. */
export const ShortcutsModel = Schema.Struct({ open: Schema.Boolean })
export type ShortcutsModel = typeof ShortcutsModel.Type
export const ShortcutsMessage = UiSchema.TaggedEnum({ Toggled: {}, Opened: {}, Closed: {} })
export type ShortcutsMessage = typeof ShortcutsMessage.Type

const shortcutsUpdate = (model: ShortcutsModel, message: ShortcutsMessage): ShortcutsModel => {
  switch (message._tag) {
    case 'Toggled':
      return { open: !model.open }
    case 'Opened':
      return { open: true }
    case 'Closed':
      return { open: false }
  }
}

/** `?` anywhere outside a field, and Escape while the sheet is open (also from its own search field). */
const shortcutsSubscriptions = <M>(model: ShortcutsModel, wrap: (message: ShortcutsMessage) => M): ReadonlyArray<Subscription.Subscription<M>> => [
  Subscription.make('shortcuts-keys', model.open, open =>
    Stream.fromEventListener<KeyboardEvent>(document, 'keydown').pipe(
      Stream.flatMap(event => {
        if (event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey && !editable(event.target)) {
          event.preventDefault()
          return Stream.make(wrap(ShortcutsMessage.Toggled()))
        }
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          return Stream.make(wrap(ShortcutsMessage.Closed()))
        }
        return Stream.empty
      }),
    ),
  ),
]

/** The board's `open` flag; the URL says whether it was open, so a reload or a shared link reopens it. */
export const BacklogModel = Schema.Struct({ open: Schema.Boolean })
export type BacklogModel = typeof BacklogModel.Type
export const BacklogMessage = UiSchema.TaggedEnum({ Opened: {}, Closed: {} })
export type BacklogMessage = typeof BacklogMessage.Type

/** Opening the board is a place worth coming back to; closing refines it, so Back does not reopen a board the user shut. */
const WriteBoardUrl = Command.make('WriteBoardUrl', { args: { open: Schema.Boolean } }, ({ open }) =>
  Effect.sync(() => PageUrl.write({ board: open ? '1' : null }, open ? 'push' : 'replace')).pipe(Effect.as(Component.noop)),
)

const backlogUpdate = (model: BacklogModel, message: BacklogMessage) => {
  const open = message._tag === 'Opened'
  return { model: { ...model, open }, commands: [WriteBoardUrl.make({ open })] }
}

/** The spend of every budget that covers a thread: what the header chip and the palette's held budgets show. */
export const BudgetsModel = Schema.Struct({ statuses: Schema.Array(BudgetStatus) })
export type BudgetsModel = typeof BudgetsModel.Type
export const BudgetsMessage = UiSchema.TaggedEnum({
  Refresh: {},
  Loaded: { statuses: Schema.Array(BudgetStatus) },
  Off: {},
  /** The island wrote a budget: the statuses it shows are the ones the chip needs. */
  Changed: {},
})
export type BudgetsMessage = typeof BudgetsMessage.Type

/** The statuses; a missing `budgets.status` means the budgets plugin is off, and nothing covers a thread. */
class LoadBudgets extends Command.Service<LoadBudgets>()('LoadBudgets', { args: {}, success: BudgetsMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(budgetsStatus, {}).pipe(
          Effect.map(statuses => BudgetsMessage.Loaded({ statuses })),
          Effect.catch(() => Effect.succeed(BudgetsMessage.Off())),
        )
    }),
  )
}

const budgetsUpdate = (model: BudgetsModel, message: BudgetsMessage) => {
  switch (message._tag) {
    case 'Changed':
    case 'Refresh':
      return { model, commands: [LoadBudgets.make()] }
    case 'Loaded':
      return { model: { statuses: message.statuses }, commands: [] }
    case 'Off':
      return { model: { statuses: [] }, commands: [] }
  }
}

/** Spend lands with each model step a run commits; that, and every state a run reaches (a pause), reads the statuses again. */
const budgetsSubscriptions = <M>(wrap: (message: BudgetsMessage) => M): ReadonlyArray<Subscription.Subscription<M, KernelClient>> => [
  Subscription.make(
    'budgets-refresh',
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { fromNow: true })))).pipe(
      Stream.filter(
        watched =>
          watched.event._tag === 'Lifecycle' ||
          (watched.event._tag === 'Activity' && watched.event.status === 'committed' && watched.event.name.endsWith(':model')),
      ),
      Stream.map(() => wrap(BudgetsMessage.Refresh())),
      Stream.catch(() => Stream.empty),
    ),
  ),
]

/**
 * The first required setup step the installation has not done: what the empty page names, with why and the one command
 * that does it. Optional steps never block a thread, so they never earn the empty page's prompt.
 */
const BlockingStep = Schema.Struct({ title: Schema.String, hint: Schema.String, command: Schema.NullOr(Schema.String) })

/** The first-run card: the checklist the page read, as JSON, and whether the card is on screen. */
export const OnboardingModel = Schema.Struct({
  /** Bumped with every report, so the card mounts again with fresh props. */
  placed: Schema.Int,
  report: Schema.String,
  dismissed: Schema.Boolean,
  /** A required step is missing and the prompt was not dismissed: the empty page keeps one prompt (VISION §2.13). */
  visible: Schema.Boolean,
  /** The step the empty page names; null once every required step is done. */
  blocking: Schema.NullOr(BlockingStep),
  error: Schema.String,
})
export type OnboardingModel = typeof OnboardingModel.Type
export const OnboardingMessage = UiSchema.TaggedEnum({
  /** `complete` decides the card, `report` is what the island reads; the answer crosses as JSON because its row types are the card's. */
  Loaded: { report: Schema.String, complete: Schema.Boolean, blocking: Schema.NullOr(BlockingStep) },
  Failed: { message: Schema.String },
  Refresh: {},
  Refreshed: {},
  Placed: {},
  Dismissed: {},
})
export type OnboardingMessage = typeof OnboardingMessage.Type

/**
 * The checklist, called by contract. The contract module loads with the first status read, not with the page: it carries
 * the plugin-manager contracts (19 kB gz, over half the page's headroom), and the shell only needs the answer.
 */
class LoadOnboarding extends Command.Service<LoadOnboarding>()('LoadOnboarding', { args: {}, success: OnboardingMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.promise(() => import('@maocode/plugin-manager/contracts')).pipe(
          Effect.flatMap(({ onboardingStatus }) => client.invoke(onboardingStatus, {})),
          Effect.match({
            onSuccess: report => {
              const step = report.steps.find(candidate => !candidate.optional && candidate.status === 'todo')
              return OnboardingMessage.Loaded({
                report: JSON.stringify(report),
                complete: report.complete,
                blocking: step === undefined ? null : { title: step.title, hint: step.hint, command: step.command },
              })
            },
            onFailure: error => OnboardingMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const onboardingUpdate = (model: OnboardingModel, message: OnboardingMessage): OnboardingModel => {
  switch (message._tag) {
    case 'Loaded':
      return {
        ...model,
        report: message.report,
        blocking: message.blocking,
        visible: model.dismissed ? false : message.blocking !== null,
        placed: model.placed + 1,
      }
    case 'Failed':
      return { ...model, error: message.message }
    case 'Dismissed':
      return { ...model, dismissed: true, visible: false }
    case 'Refresh':
    case 'Refreshed':
    case 'Placed':
      return model
  }
}

/** What the active profile asks of the page; `null` fields ask nothing. */
/** What the active profile asks of the page; `null` fields ask nothing. */
export const ProfileLook = Schema.Struct({ profile: Schema.NullOr(Schema.String), theme: Schema.NullOr(Schema.String), layout: Schema.NullOr(Schema.String) })
export type ProfileLook = typeof ProfileLook.Type

/** The active profile's look, which the shell's theme and layout subscriptions apply; the panel reads the rest itself. */
export const ProfilesModel = Schema.Struct({ look: ProfileLook })
export type ProfilesModel = typeof ProfilesModel.Type
export const ProfilesMessage = UiSchema.TaggedEnum({
  Loaded: { look: ProfileLook },
  /** The panel's chunk loaded. */
  Ready: {},
})
export type ProfilesMessage = typeof ProfilesMessage.Type

const profilesUpdate = (model: ProfilesModel, message: ProfilesMessage): ProfilesModel => (message._tag === 'Loaded' ? { look: message.look } : model)

export class ChromeParts {
  /** What the children's Commands need: the page's connection. */
  static readonly layer = Layer.mergeAll(LoadBudgets.layer, LoadOnboarding.layer)
  static readonly loadBudgets = LoadBudgets.make
  static readonly loadOnboarding = LoadOnboarding.make
  static readonly onboardingInitial: OnboardingModel = { placed: 0, report: 'null', dismissed: false, visible: false, blocking: null, error: '' }
  static readonly profilesInitial: ProfilesModel = { look: { profile: null, theme: null, layout: null } }
  static readonly pluginManagerUpdate = pluginManagerUpdate
  static readonly shortcutsUpdate = shortcutsUpdate
  static readonly shortcutsSubscriptions = shortcutsSubscriptions
  static readonly backlogUpdate = backlogUpdate
  static readonly budgetsUpdate = budgetsUpdate
  static readonly budgetsSubscriptions = budgetsSubscriptions
  static readonly onboardingUpdate = onboardingUpdate
  static readonly profilesUpdate = profilesUpdate
}
