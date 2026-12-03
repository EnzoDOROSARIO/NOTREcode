import { contribute, defineOperation, whenLoaded } from '@maocode/kernel'
import { Effect, Schema } from 'effect'

/**
 * The UI plugins contribute, as data any client reads: the named slots and panel kinds (`ui.contributions`), where a
 * contribution's code loads from (`ui.module`), and how the timeline draws a tool's row (`ToolView`). A contracts-only
 * module, so a plugin declares its UI without depending on the layout that draws it.
 */

/**
 * A named slot plugins put UI in. The well-known names are below; `<area>.<part>` names and `timeline.card:<type>`
 * (one slot per timeline card type) are open, so a plugin can declare a slot of its own and others can fill it.
 * `markdown.inline:<scheme>` draws a `<scheme>:<value>` token a message writes (`jj:kxqpmzvw`) inside its line: the item
 * gets `{ threadId, value }`, and a token no item claims stays text.
 */
export const SlotName = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*(\.[a-z][a-zA-Z0-9-]*)+(:[A-Za-z0-9._-]+)?$/))
export type SlotName = typeof SlotName.Type

export const knownSlots = [
  'thread.header.lead',
  'thread.header.actions',
  'thread.composer.start',
  'thread.composer.end',
  'timeline.card:<type>',
  'timeline.tool.body:<tool>',
  'markdown.inline:<scheme>',
  'sidebar.sections',
  'settings.sections',
  'palette.actions',
  'statusbar.items',
] as const

/**
 * Where a contribution's code comes from. `Builtin`: a module the page already knows by id (first-party plugins
 * bundled with the shell). `Module`: a prebuilt ES module in the plugin's own folder, read with `ui.module` and
 * imported in the page (trusted plugins); its default export answers `{ component, events }`, an Effect UI component
 * (docs/guide/plugin-author.md §4b). `Frame`: a page from the plugin's folder in a sandboxed iframe
 * that talks only through `postMessage` kernel calls filtered by the plugin's grants (isolated plugins). `Island`: a
 * bundled plugin's Effect UI component, loaded from its `./ui/*` package export when drawn.
 */
const sources = [
  Schema.TaggedStruct('Builtin', { id: Schema.NonEmptyString }),
  Schema.TaggedStruct('Module', { path: Schema.NonEmptyString }),
  Schema.TaggedStruct('Island', { module: Schema.NonEmptyString }),
  Schema.TaggedStruct('Frame', { path: Schema.NonEmptyString }),
] as const
export const UiSource = Schema.Union(sources)
export type UiSource = typeof UiSource.Type

/**
 * A slot item with no code of its own: the page draws it as one of its own controls (a 30 px rail button, a row of the
 * phone's menu) from the item's `title` and `icon`, and a press runs the page command (`page.*`, as a palette row runs
 * one). It loads nothing, so it draws on the first frame, and the TUI, the palette and an agent read what it does from
 * the data. Its `id` is the control's element id (`open-board`), so pick one that is unique on the page.
 */
const CommandSource = Schema.TaggedStruct('Command', {
  command: Schema.String.check(Schema.isPattern(/^page\.[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*$/)),
  input: Schema.Record(Schema.String, Schema.Json),
})
export type SlotCommand = typeof CommandSource.Type

const Ordering = {
  before: Schema.optionalKey(Schema.Array(Schema.String)),
  after: Schema.optionalKey(Schema.Array(Schema.String)),
  rank: Schema.optionalKey(Schema.Number),
  /** The id of another item in the same slot this item stands in for. */
  replace: Schema.optional(Schema.NonEmptyString),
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
    /**
     * `true`: the shell offers the panel a tab in the left sidebar's rail once per device; the person can close or move
     * it like any tab. Default false.
     */
    rail: Schema.optionalKey(Schema.Boolean),
    source: UiSource,
  }),
  Schema.TaggedStruct('SlotItem', {
    plugin: Schema.NonEmptyString,
    slot: SlotName,
    id: Schema.NonEmptyString,
    title: Schema.optionalKey(Schema.String),
    icon: Schema.optionalKey(Schema.String),
    ...Ordering,
    source: Schema.Union([...sources, CommandSource]),
  }),
  /**
   * How the timeline draws one tool's row, as data so the row draws with no chunk: its label and icon, the one line
   * that sums up the call (`summary`) and the one that sums up its answer (`result`). Each is a list of templates over
   * the call, `{input.path}` or `exit {output.exitCode}` (a path's `.length` counts a list); the first whose every
   * field is there is drawn. The plugin that owns the tool contributes it, core tools included (PRINCIPLES 11); a tool
   * nobody describes gets the generic row. What the opened row shows is the `timeline.tool.body:<tool>` slot.
   */
  Schema.TaggedStruct('ToolView', {
    plugin: Schema.NonEmptyString,
    id: Schema.NonEmptyString,
    /** The operation id the call names (`fs.read`, `shell.run`). */
    tool: Schema.NonEmptyString,
    label: Schema.NonEmptyString,
    icon: Schema.optionalKey(Schema.String),
    summary: Schema.optionalKey(Schema.Array(Schema.String)),
    result: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  /**
   * A command the composer's `/` and `+` menus offer (DSH's slash commands): `/<slash>` with its title and a line on what
   * it does, under its `section` (`thread`: about this thread, beside it; `commands`; `mcp`: MCP servers). It runs a page
   * command (`page.*`, as the palette runs one) or an operation whose input names the focused thread as `{threadId}`.
   */
  Schema.TaggedStruct('ComposerCommand', {
    plugin: Schema.NonEmptyString,
    id: Schema.NonEmptyString,
    slash: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)),
    title: Schema.NonEmptyString,
    description: Schema.optionalKey(Schema.String),
    /** An icon name the page knows (`iconMasks`: `plan`, `chat`, `archive`…); a generic mark otherwise. */
    icon: Schema.optionalKey(Schema.String),
    section: Schema.Literals(['thread', 'commands', 'mcp']),
    run: Schema.Union([
      Schema.TaggedStruct('Page', { command: Schema.NonEmptyString, input: Schema.Record(Schema.String, Schema.Json) }),
      Schema.TaggedStruct('Operation', { operation: Schema.NonEmptyString, input: Schema.Record(Schema.String, Schema.Json) }),
    ]),
    /** `true`: offered only once the thread exists (an operation on it); a new thread's menu leaves it out. */
    needsThread: Schema.optionalKey(Schema.Boolean),
    /** `true`: also offered in the composer's ⋯ menu beside the model (DSH's more actions), under its `title`. */
    more: Schema.optionalKey(Schema.Boolean),
  }),
])
export type UiContribution = typeof UiContribution.Type
export type ToolView = Extract<UiContribution, { readonly _tag: 'ToolView' }>
export type ComposerCommand = Extract<UiContribution, { readonly _tag: 'ComposerCommand' }>

export const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  description:
    "The UI plugins contribute: panel kinds (dockable views), slot items (named places such as thread.header.actions or statusbar.items) with their order constraints and where their code loads from, tool row views, and the composer's `/` commands. Plugins add entries with `contributeUi`. Read-only.",
  input: Schema.Struct({ slot: Schema.optionalKey(SlotName) }),
  output: Schema.Array(UiContribution),
})

/**
 * Adds a plugin's UI entries to `ui.contributions` (a finalize contribution, like `exposeTools`). Guarded by
 * `whenLoaded`, so a kernel without the layout plugin skips the declaration and still loads the plugin.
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
