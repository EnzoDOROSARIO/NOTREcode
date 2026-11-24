import { contribute, defineOperation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { WorkbenchDocument, WorkbenchDocumentInvalid } from './layout/document.ts'
import { whenLoaded } from './when-loaded.ts'

/**
 * The workbench's kernel operations: where a device's layout and the named presets are stored, and the UI plugins
 * contribute. Every client (web, TUI, palette, an agent, `mao`) reads and writes layouts through these, never through
 * browser storage, so a layout is portable and inspectable like any other setting.
 */

/** A device's own id (the web shell mints one per browser profile); layouts are per device, presets per user. */
export const DeviceId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/))

export const PresetName = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(80))

/**
 * A named slot plugins put UI in. The well-known names are below; `<area>.<part>` names and `timeline.card:<type>`
 * (one slot per timeline card type) are open, so a plugin can declare a slot of its own and others can fill it.
 */
export const SlotName = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*(\.[a-z][a-zA-Z0-9-]*)+(:[A-Za-z0-9._-]+)?$/))
export type SlotName = typeof SlotName.Type

export const knownSlots = [
  'thread.header.actions',
  'thread.composer.accessories',
  'timeline.card:<type>',
  'sidebar.sections',
  'settings.sections',
  'palette.actions',
  'statusbar.items',
] as const

/**
 * Where a contribution's code comes from. `Builtin`: a module the page already knows by id (first-party plugins
 * bundled with the shell). `Module`: a prebuilt ES module in the plugin's own folder, read with `ui.module` and
 * imported in the page (trusted plugins). `Frame`: a page from the plugin's folder in a sandboxed iframe that talks
 * only through `postMessage` kernel calls filtered by the plugin's grants (isolated plugins).
 */
export const UiSource = Schema.Union([
  Schema.TaggedStruct('Builtin', { id: Schema.NonEmptyString }),
  Schema.TaggedStruct('Module', { path: Schema.NonEmptyString }),
  Schema.TaggedStruct('Frame', { path: Schema.NonEmptyString }),
])
export type UiSource = typeof UiSource.Type

const Ordering = {
  before: Schema.optionalKey(Schema.Array(Schema.String)),
  after: Schema.optionalKey(Schema.Array(Schema.String)),
  rank: Schema.optionalKey(Schema.Number),
}

/** A UI contribution as data: what `ui.contributions` lists, so the TUI and the palette can reflect it too. */
export const UiContribution = Schema.Union([
  Schema.TaggedStruct('PanelKind', {
    plugin: Schema.NonEmptyString,
    id: Schema.NonEmptyString,
    title: Schema.NonEmptyString,
    icon: Schema.optionalKey(Schema.String),
    /** `false`: one instance at most; opening it again focuses the open one. Default true. */
    multiple: Schema.optionalKey(Schema.Boolean),
    source: UiSource,
  }),
  Schema.TaggedStruct('SlotItem', {
    plugin: Schema.NonEmptyString,
    slot: SlotName,
    id: Schema.NonEmptyString,
    title: Schema.optionalKey(Schema.String),
    icon: Schema.optionalKey(Schema.String),
    ...Ordering,
    source: UiSource,
  }),
])
export type UiContribution = typeof UiContribution.Type

export const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  description:
    'The UI plugins contribute: panel kinds (dockable views) and slot items (named places such as thread.header.actions or statusbar.items), with their order constraints and where their code loads from. Plugins add entries with `contributeUi`. Read-only.',
  input: Schema.Struct({ slot: Schema.optionalKey(SlotName) }),
  output: Schema.Array(UiContribution),
})

/**
 * Adds a plugin's UI entries to `ui.contributions` (a finalize contribution, like `exposeTools`). Guarded by
 * `whenLoaded`, so a kernel without the workbench plugin skips the declaration and still loads the plugin.
 */
export const contributeUi = (options: { readonly plugin: string; readonly entries: ReadonlyArray<UiContribution> }) =>
  whenLoaded(
    contribute(uiContributions).finalize({
      name: `ui-${options.plugin}`,
      map: (entries, input) =>
        Effect.succeed([...entries, ...options.entries.filter(entry => input.slot === undefined || (entry._tag === 'SlotItem' && entry.slot === input.slot))]),
    }),
  )

export class UiModuleUnavailable extends Schema.TaggedError<UiModuleUnavailable>()('UiModuleUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const uiModule = defineOperation({
  id: 'ui.module',
  kind: 'query',
  description:
    "Read one prebuilt UI file (ES module, CSS or a sandboxed frame's HTML) from a plugin's own folder, with its SHA-256, so a client loads plugin UI over the same channel as every other call (also through the relay). Only files under the plugin's `ui/` directory are served. Read-only.",
  input: Schema.Struct({ plugin: Schema.NonEmptyString, path: Schema.NonEmptyString }),
  output: Schema.Struct({ source: Schema.String, sha256: Schema.String, contentType: Schema.Literals(['text/javascript', 'text/css', 'text/html']) }),
  error: UiModuleUnavailable,
})

export class WorkbenchStorageFailure extends Schema.TaggedError<WorkbenchStorageFailure>()('WorkbenchStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class WorkbenchPresetMissing extends Schema.TaggedError<WorkbenchPresetMissing>()('WorkbenchPresetMissing', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const StoredLayout = Schema.Struct({ document: Schema.NullOr(WorkbenchDocument), updatedAt: Schema.NullOr(Schema.Int) })

export const workbenchLayoutGet = defineOperation({
  id: 'workbench.layout.get',
  kind: 'query',
  description:
    "This device's saved workbench layout (split tree, tabs, floating groups, each panel's state), migrated to the current version; `document: null` when the device has none yet and the client shows its default. Read-only.",
  input: Schema.Struct({ device: DeviceId }),
  output: StoredLayout,
  error: WorkbenchStorageFailure,
})

export const workbenchLayoutSet = defineOperation({
  id: 'workbench.layout.set',
  kind: 'mutation',
  description:
    "Save this device's workbench layout. The document is validated: an invalid tree is refused and the stored layout is kept. Runs only when the user asked (the web shell saves after the user rearranges panels).",
  input: Schema.Struct({ device: DeviceId, document: WorkbenchDocument }),
  output: Schema.Struct({ updatedAt: Schema.Int }),
  error: Schema.Union([WorkbenchStorageFailure, WorkbenchDocumentInvalid]),
})

export const workbenchLayoutReset = defineOperation({
  id: 'workbench.layout.reset',
  kind: 'mutation',
  description:
    "Forget this device's saved layout so the client shows the default arrangement. Runs only when the user asked; `confirm: true` is required. Saved presets are kept, so a preset restores an arrangement afterwards.",
  input: Schema.Struct({ device: DeviceId, confirm: Schema.Literal(true) }),
  output: Schema.Struct({ removed: Schema.Boolean }),
  error: WorkbenchStorageFailure,
})

export const PresetSummary = Schema.Struct({ name: PresetName, panels: Schema.Int, updatedAt: Schema.Int })

export const workbenchPresetsList = defineOperation({
  id: 'workbench.presets.list',
  kind: 'query',
  description: 'The named workbench layout presets the user saved (shared by every device), newest first, with their panel counts. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({ presets: Schema.Array(PresetSummary) }),
  error: WorkbenchStorageFailure,
})

export const workbenchPresetsGet = defineOperation({
  id: 'workbench.presets.get',
  kind: 'query',
  description: 'One saved workbench layout preset by name, migrated to the current version. Read-only.',
  input: Schema.Struct({ name: PresetName }),
  output: Schema.Struct({ name: PresetName, document: WorkbenchDocument, updatedAt: Schema.Int }),
  error: Schema.Union([WorkbenchStorageFailure, WorkbenchPresetMissing]),
})

export const workbenchPresetsSave = defineOperation({
  id: 'workbench.presets.save',
  kind: 'mutation',
  description: 'Save a workbench layout under a name, replacing a preset of the same name. Runs only when the user asked.',
  input: Schema.Struct({ name: PresetName, document: WorkbenchDocument }),
  output: PresetSummary,
  error: Schema.Union([WorkbenchStorageFailure, WorkbenchDocumentInvalid]),
})

export const workbenchPresetsRemove = defineOperation({
  id: 'workbench.presets.remove',
  kind: 'mutation',
  description: 'Delete a saved workbench layout preset. Runs only when the user asked; irreversible, so `confirm: true` is required.',
  input: Schema.Struct({ name: PresetName, confirm: Schema.Literal(true) }),
  output: Schema.Struct({ removed: Schema.Boolean }),
  error: WorkbenchStorageFailure,
})

export const workbenchOperations = [
  uiContributions,
  uiModule,
  workbenchLayoutGet,
  workbenchLayoutSet,
  workbenchLayoutReset,
  workbenchPresetsList,
  workbenchPresetsGet,
  workbenchPresetsSave,
  workbenchPresetsRemove,
] as const
