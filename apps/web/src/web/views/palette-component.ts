import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import type { FieldSpec } from '@maocode/runtime-contracts/schema-fields'
import { SelectField } from '@maocode/web-plugin/select-field'
import { Duration, Effect, Queue, Schema, Stream } from 'effect'
import { classes, inlineError, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { fuzzyMatches } from '../fuzzy.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { KernelClient } from '../kernel-client.ts'
import { pageRegistry } from '../shell/page-registry.ts'
import { overlayStyles } from './overlay-styles.ts'
import { loadedShellActions, loadShellActions, PaletteContext } from './palette.ts'
import { commandsOnly, everything, PaletteRows } from './palette-rows.ts'
import { PaletteScopes, ScopesRead } from './palette-scopes.ts'
import { bindingOf, isApple, keyLabel, shortcutFor, type Shortcut } from './shortcuts-list.ts'
import { type BoundPaletteRow, WebCommands } from '../ui-control/commands.ts'
import { WebKeys } from '../ui-control/key-bindings.ts'
import { PaletteCommand } from '../ui-control/palette-command.ts'
import { loadedPaletteTools, loadPaletteTools, PaletteTool, toolFormFor, ToolForm, ToolResult } from './palette-tools.ts'

/**
 * The command palette's body as an Effect UI component (`plans/30-effect-ui.md`, phase 3): the query, the rows and the
 * arrow keys' highlight, the `threads.search` hits, `tools.list` and a generated tool's form, call and result are its
 * own. The shell keeps whether it is open and what a command seeded it with (a query, a tool's form, a refusal), and
 * hears back the one row that ran: a shell action, a thread, or a human-only approval stays the shell's to run.
 */

export const PaletteProps = Schema.Struct({
  /** The query a command typed (`page.palette.open`), or empty. */
  query: Schema.String,
  /** The exposed operation whose form opens at once (`page.palette.tool`), or empty. */
  tool: Schema.String,
  /** Why the shell's last palette request was refused: shown until the person types. */
  error: Schema.String,
  context: PaletteContext,
})
export type PaletteProps = typeof PaletteProps.Type

export const PaletteMessage = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  Moved: { key: Schema.String },
  Ran: { command: PaletteCommand },
  Closed: {},
  /** A tab chosen by a click, a typed prefix, or Backspace in an empty field (back to Everything). */
  ScopeChosen: { scope: Schema.String },
  /** A prefix pressed (a `?` row, the hint line, the Prefixes button's `?`): the field takes the focus, then the prefix. */
  PrefixPicked: { prefix: Schema.String },
  /** A row that opens a nested page (`Change theme…`): its rows alone, under its title, with an empty field. */
  PageOpened: { page: Schema.String, title: Schema.String },
  ScopesFound: { query: Schema.String, read: ScopesRead },
  ToolsLoaded: { tools: Schema.Array(PaletteTool) },
  ActionsLoaded: {},
  RowsRead: { name: Schema.String, answer: Schema.Json },
  CommandsChanged: {},
  Failed: { message: Schema.String },
  ToolEdited: { key: Schema.String, value: Schema.String },
  ToolConfirmed: {},
  ToolSubmitted: {},
  ToolBack: {},
  ToolAnswered: { result: ToolResult },
  ToolFailed: { message: Schema.String },
  Focused: {},
})
export type PaletteMessage = typeof PaletteMessage.Type

/** What the palette tells the shell: the command the chosen row runs, by id, or that it closed. */
export const PaletteEvents = UiSchema.TaggedEnum({
  Ran: { command: PaletteCommand },
  Closed: {},
})

/** The shell actions' chunk (`shell-actions.ts`), shared with WebMCP: fetched once, the rows list them from then on. */
class LoadActions extends Command.Service<LoadActions>()('palette/LoadActions', { args: {}, success: PaletteMessage }) {
  static readonly layer = this.toLayer(Effect.succeed(() => loadShellActions.pipe(Effect.as(PaletteMessage.ActionsLoaded()))))
}

/**
 * Every open reads `tools.list` again, so an operation a plugin just exposed is a row without a page reload; the first
 * open fetches the form, call and render code with it.
 */
export class LoadTools extends Command.Service<LoadTools>()('palette/LoadTools', { args: {}, success: PaletteMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        loadPaletteTools.pipe(
          Effect.flatMap(body => body.list(client)),
          Effect.map(tools => PaletteMessage.ToolsLoaded({ tools })),
          Effect.catch(error => Effect.succeed(PaletteMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** One page command's row query (`PageCommand.rows`), read once per open when the query first names it. */
export class ReadRows extends Command.Service<ReadRows>()('palette/ReadRows', {
  args: { name: Schema.String, operation: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
  success: PaletteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (rows: { readonly name: string; readonly operation: string; readonly input: Readonly<Record<string, Schema.Json>> }) =>
        client.invokeById(rows.operation, rows.input).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)),
          Effect.map(answer => PaletteMessage.RowsRead({ name: rows.name, answer })),
          Effect.catch(error => Effect.succeed(PaletteMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/**
 * The scopes' rows for a query (`palette-scopes.ts`): typing restarts the run, so the delay debounces and only the query
 * that rests for 150 ms reaches the kernel; the rows at rest (Recent threads) are read at once.
 */
export class ReadScopes extends Command.Service<ReadScopes>()('palette/ReadScopes', {
  args: { query: Schema.String, threadId: Schema.String },
  success: PaletteMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ query, threadId }: { readonly query: string; readonly threadId: string }) =>
        (query === '' ? Effect.void : Effect.sleep(Duration.millis(150))).pipe(
          Effect.andThen(PaletteScopes.read({ query, threadId })),
          Effect.provideService(KernelClient, client),
          Effect.map(read => PaletteMessage.ScopesFound({ query, read })),
          Effect.catch(error => Effect.succeed(PaletteMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** A generated form's call: the operation by id, its output rendered with the exposure's `render` spec. */
export class RunTool extends Command.Service<RunTool>()('palette/RunTool', {
  args: { operation: Schema.String, input: Schema.Json },
  success: PaletteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ operation, input }: { readonly operation: string; readonly input: Schema.Json }) =>
        loadPaletteTools.pipe(
          Effect.flatMap(body => body.answer(client, { _tag: 'RunTool', operation, input })),
          Effect.map(answer =>
            answer._tag === 'Tool'
              ? PaletteMessage.ToolAnswered({ result: answer.result })
              : PaletteMessage.ToolFailed({ message: answer._tag === 'Failed' ? answer.message : answer.state }),
          ),
          Effect.catch(error => Effect.succeed(PaletteMessage.ToolFailed({ message: describeError(error) }))),
        )
    }),
  )
}

const PaletteInput = Html.ref('PaletteInput', 'input')

/** A form takes the focus on its first field as it appears: the row that opened it was chosen from the query field. */
export const FocusFirstField = Mount.make('PaletteFocusFirstField', { args: {} }, (element: Element) =>
  Effect.sync(() => {
    const target = element.querySelector('input, select, textarea, #tool-run')
    if (target instanceof HTMLElement) target.focus()
  }),
)

const styles = {
  body: css.class({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }),
  searchRow: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 1.25,
    paddingBlock: 0,
    paddingInline: 1.75,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    color: 'fg-subtle',
  }),
  input: css.class({
    flex: 1,
    height: '48px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'base',
    outline: 'none',
    _placeholder: { color: 'fg-subtle' },
    phone: { height: '52px' },
  }),
  list: css.class({ minHeight: 0, padding: 0.75, overflowY: 'auto' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    width: '100%',
    minHeight: '36px',
    $raw: { padding: '7px 10px' },
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    '&[data-active="true"]': { backgroundColor: 'bg-active' },
    phone: { minHeight: '44px' },
  }),
  lines: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', flex: 1, minWidth: 0 }),
  label: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  match: css.class({ backgroundColor: 'transparent', color: 'accent-ink', fontWeight: 'semibold' }),
  description: css.class({ maxWidth: '100%', color: 'fg-subtle', fontSize: 'xs' }),
  // DSH's thread marks: a ring while it works, a dot while it waits on someone, × when it failed, ✓ when done.
  state: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '14px',
    height: '14px',
    boxSizing: 'border-box',
    borderRadius: 'full',
    color: 'fg-subtle',
    fontSize: 'sm',
    lineHeight: 1,
    '&[data-state="idle"], &[data-state="none"]': { borderWidth: '1.5px', borderStyle: 'solid', borderColor: 'border-strong' },
    '&[data-state="working"]': { borderWidth: '1.5px', borderStyle: 'solid', borderColor: 'accent', borderTopColor: 'transparent' },
    '&[data-state="waiting"]': {
      borderWidth: '3px',
      borderStyle: 'solid',
      borderColor: 'transparent',
      backgroundColor: 'warning',
      backgroundClip: 'padding-box',
    },
    '&[data-state="failed"]': { color: 'danger-ink' },
    '&[data-state="done"]': { color: 'success-ink' },
  }),
  // A phone has no keyboard to press them with.
  keys: css.class({ display: 'inline-flex', flex: 'none', gap: 0.5, phone: { display: 'none' } }),
  chevron: css.class({ flex: 'none', color: 'fg-subtle' }),
  keysThen: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  key: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '20px',
    height: '20px',
    paddingInline: 0.5,
    boxSizing: 'border-box',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontFamily: 'inherit',
    fontSize: 'xs',
  }),
  tabsRow: css.class({ display: 'flex', flex: 'none', alignItems: 'center', gap: 1, paddingInline: 1.25, paddingBlock: 0.75 }),
  tabs: css.class({ display: 'flex', flex: 1, minWidth: 0, gap: 0.25, overflowX: 'auto', scrollbarWidth: 'none' }),
  tab: css.class({
    flex: 'none',
    minHeight: '28px',
    paddingInline: 1.25,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    '&[aria-selected="true"]': { backgroundColor: 'bg-active', color: 'fg', fontWeight: 'medium' },
    phone: { minHeight: '44px' },
  }),
  prefixesButton: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
  hideOnPhone: css.class({ phone: { display: 'none' } }),
  ask: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  tabPrefix: css.class({ marginLeft: 0.75, color: 'fg-subtle', fontSize: 'xs' }),
  prefixHint: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    margin: 0,
    paddingInline: 1.25,
    paddingBlock: 0.5,
    overflowX: 'auto',
    scrollbarWidth: 'none',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    whiteSpace: 'nowrap',
  }),
  prefixPick: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 0.5,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
  footer: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 2,
    paddingInline: 1.75,
    paddingBlock: 0.75,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    color: 'fg-muted',
    fontSize: 'xs',
    phone: { display: 'none' },
  }),
  hint: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5 }),
  form: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, minHeight: 0, padding: 1.75, overflowY: 'auto' }),
  title: css.class({ margin: 0, fontSize: 'base', fontWeight: 'semibold' }),
  formDescription: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm' }),
  control: css.class({
    minHeight: '36px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    phone: { minHeight: '44px' },
  }),
  confirm: css.class({ display: 'flex', alignItems: 'center', gap: 1, color: 'danger-ink', fontSize: 'sm', phone: { minHeight: '44px' } }),
  actions: css.class({ display: 'flex', gap: 1 }),
  button: css.class({
    minHeight: '36px',
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    cursor: 'pointer',
    phone: { minHeight: '44px', minWidth: '44px' },
  }),
  output: css.class({ margin: 0, maxHeight: '220px', overflow: 'auto', fontFamily: 'mono', fontSize: 'xs', whiteSpace: 'pre-wrap' }),
  status: css.class({ color: 'fg-muted' }),
  table: css.class({ width: '100%', borderCollapse: 'collapse', fontSize: 'xs', '& th, & td': { paddingInline: 0.75, paddingBlock: 0.5, textAlign: 'left' } }),
}

const PaletteModel = Schema.Struct({
  query: Schema.String,
  /** The row the keys highlight; empty means the first one. */
  active: Schema.String,
  /** The tab: Everything (`''`), the commands alone (`>`) or a scope's id. */
  scope: Schema.String,
  /** The scopes' last read: the tabs on offer and their rows for `scopedQuery`. */
  scoped: ScopesRead,
  scopedQuery: Schema.String,
  /** The open nested page's title, while `scope` is one (`page:<action>`). */
  pageTitle: Schema.String,
  loading: Schema.Boolean,
  error: Schema.String,
  /** What `tools.list` offered at this open: one generated row per exposed operation. */
  tools: Schema.Array(PaletteTool),
  /** The shell actions' chunk arrived: the rows read it from its module (`loadedShellActions`), functions and all. */
  actionsReady: Schema.Boolean,
  /** The page commands whose row query this open asked for already. */
  asked: Schema.Array(Schema.String),
  /** Their answers, by action name. */
  queried: Schema.Record(Schema.String, Schema.Json),
  /** The generated action being filled in; `null` lists the rows. */
  form: Schema.NullOr(ToolForm),
  result: Schema.NullOr(ToolResult),
  running: Schema.Boolean,
})
type PaletteModel = typeof PaletteModel.Type

const PaletteDef = Html.component({
  name: 'Palette',
  props: PaletteProps,
  model: PaletteModel,
  message: PaletteMessage,
  events: PaletteEvents,
})

/**
 * What the palette lists for its model and the shell's current context: the same ranking the shell's rows always had
 * (`PaletteRows.rows`). The context is the live prop, never a copy taken at open: a plugin panel that registers while the
 * palette is open (the plugins' UI loads after boot) gets its row without the query changing.
 */
export const paletteRows = (model: PaletteModel, context: PaletteContext): ReadonlyArray<BoundPaletteRow> =>
  WebCommands.rows(
    PaletteRows.rows({
      query: model.query,
      context,
      tools: model.tools,
      actions: loadedShellActions() ?? [],
      queried: model.queried,
      // A read for an older query lists nothing: its rows would run for words no longer typed.
      scoped: model.scopedQuery === model.query.trim() ? model.scoped : { scopes: model.scoped.scopes, rows: {} },
      scope: model.scope,
    }),
  )

/** The row queries a query names now and this open has not read: each command's, once. */
const rowReads = (model: PaletteModel, context: PaletteContext) => {
  const query = { ...context, query: model.query }
  const reads = (loadedShellActions() ?? []).flatMap(action => {
    const read = model.asked.includes(action.name) ? undefined : action.rows?.read(query)
    return read === undefined ? [] : [{ name: action.name, ...read }]
  })
  return { asked: [...model.asked, ...reads.map(read => read.name)], commands: reads.map(read => ReadRows.make(read)) }
}

const activeKey = (model: PaletteModel, rows: ReadonlyArray<BoundPaletteRow>) =>
  rows.some(row => row.key === model.active) ? model.active : (rows[0]?.key ?? '')

/** Every registration on the page's registry: the plugins' page commands arrive with `ui.contributions`. */
const commandChanges = Stream.callback<PaletteMessage>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => pageRegistry.subscribe(() => Queue.offerUnsafe(queue, PaletteMessage.CommandsChanged()))),
    unsubscribe => Effect.sync(unsubscribe),
  ).pipe(Effect.andThen(Effect.never)),
)

const fieldId = (field: FieldSpec) => `tool-field-${field.flag.replace(/[^A-Za-z0-9_-]/gu, '-')}`

export const PaletteNoDeps = PaletteDef.make({
  init: $ => {
    const query = $.props.query
    const seeded = $.set({
      query,
      active: '',
      scope: everything,
      scoped: { scopes: PaletteScopes.known($.props.context.threadId), rows: {}, error: '' },
      scopedQuery: '',
      pageTitle: '',
      loading: query.trim() !== '',
      error: $.props.error,
      tools: [],
      actionsReady: loadedShellActions() !== undefined,
      asked: [],
      queried: {},
      form: $.props.tool === '' ? null : toolFormFor($.props.tool),
      result: null,
      running: false,
    })
    const rows = rowReads(seeded.model, $.props.context)
    const opened = seeded.evolve({ asked: rows.asked })
    const reads = [LoadTools.make(), ...(loadedShellActions() === undefined ? [LoadActions.make()] : []), ...rows.commands]
    const search = [ReadScopes.make({ query: query.trim(), threadId: $.props.context.threadId })]
    // A form opened by a command takes its own focus as it mounts; the rows start in the query field.
    return $.props.tool === ''
      ? opened.run(
          ...reads,
          ...search,
          HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused()),
        )
      : opened.run(...reads, ...search)
  },
  update: {
    // A typed `t:` or `>` opens that tab and leaves the rest in the field, as DSH's prefixes and VS Code's `>` do.
    Typed: ($, { value }) => {
      // `?` lists the prefixes in Everything, from any tab: nothing to search for.
      if (value.trim() === PaletteScopes.help) return $.evolve({ query: value, scope: everything, active: '', loading: false, error: '' })
      const prefixed = PaletteScopes.prefixed(value, $.model.scoped.scopes)
      const query = prefixed?.rest ?? value
      const typed = $.evolve({ query, scope: prefixed?.scope ?? $.model.scope, active: '', loading: query.trim() !== '', error: '' })
      const rows = rowReads(typed.model, $.props.context)
      return typed.evolve({ asked: rows.asked }).run(...rows.commands, ReadScopes.make({ query: query.trim(), threadId: $.props.context.threadId }))
    },
    ScopeChosen: ($, { scope }) => $.evolve({ scope, active: '' }).run(HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused())),
    PrefixPicked: ($, { prefix }) => $.run(HtmlCommand.focus(PaletteInput, () => PaletteMessage.Typed({ value: prefix }))),
    PageOpened: ($, { page, title }) =>
      $.evolve({ scope: page, pageTitle: title, query: '', active: '' }).run(
        ReadScopes.make({ query: '', threadId: $.props.context.threadId }),
        HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused()),
      ),
    Moved: ($, { key }) => $.evolve({ active: key }),
    // A row is the command it names (`ui-control/commands.ts`): the shell runs it through the page's controller, so a
    // row that opens an operation's form is `page.palette.tool` and this body remounts on the seed with the form.
    Ran: ($, { command }) => $.emit(PaletteEvents.Ran({ command })),
    Closed: $ => $.emit(PaletteEvents.Closed()),
    // A tab whose plugin went off while the palette was open falls back to Everything.
    ScopesFound: ($, { query, read }) => {
      // A prefix seeded (`page.palette.open` with `t:`) or typed before the first read names its tab once the scopes are known.
      const seeded = $.model.scope === everything ? PaletteScopes.prefixed($.model.query, read.scopes) : null
      if (seeded !== null)
        return $.evolve({ scoped: read, scope: seeded.scope, query: seeded.rest, active: '', loading: seeded.rest.trim() !== '' }).run(
          ReadScopes.make({ query: seeded.rest.trim(), threadId: $.props.context.threadId }),
        )
      return $.evolve({
        scoped: read,
        scopedQuery: query,
        loading: false,
        // A refusal the shell seeded stays until the person types; a scope that could not be read says so.
        error: read.error === '' ? $.model.error : read.error,
        scope:
          $.model.scope === everything ||
          $.model.scope === commandsOnly ||
          $.model.scope.startsWith('page:') ||
          read.scopes.some(scope => scope.id === $.model.scope)
            ? $.model.scope
            : everything,
      })
    },
    ToolsLoaded: ($, { tools }) => $.evolve({ tools }),
    ActionsLoaded: $ => {
      const ready = $.evolve({ actionsReady: true })
      const rows = rowReads(ready.model, $.props.context)
      return ready.evolve({ asked: rows.asked }).run(...rows.commands)
    },
    // A plugin's commands register once the page's `ui.contributions` answers, maybe after the person typed.
    CommandsChanged: $ => {
      const rows = rowReads($.model, $.props.context)
      return rows.commands.length === 0 ? $ : $.evolve({ asked: rows.asked }).run(...rows.commands)
    },
    RowsRead: ($, { name, answer }) => $.evolve({ queried: { ...$.model.queried, [name]: answer } }),
    // A failure while a form is open is that form's own: it stays beside the fields the person filled in.
    Failed: ($, { message }) =>
      $.model.form === null ? $.evolve({ error: message, loading: false }) : $.evolve({ loading: false, form: { ...$.model.form, error: message } }),
    ToolEdited: ($, { key, value }) =>
      $.model.form === null ? $ : $.evolve({ form: { ...$.model.form, values: { ...$.model.form.values, [key]: value }, error: '' } }),
    ToolConfirmed: $ => ($.model.form === null ? $ : $.evolve({ form: { ...$.model.form, confirmed: !$.model.form.confirmed, error: '' } })),
    ToolSubmitted: $ => {
      const form = $.model.form
      const tool = form === null ? undefined : $.model.tools.find(each => each.operation === form.operation)
      const body = loadedPaletteTools()
      if (form === null || tool === undefined || body === undefined || $.model.running) return $
      const built = body.inputOf(tool, form)
      if ('error' in built) return $.evolve({ form: { ...form, error: built.error } })
      // The previous refusal is about the values just changed: the run clears it before asking again.
      return $.evolve({ running: true, error: '', form: { ...form, error: '' } }).run(RunTool.make({ operation: tool.operation, input: built.input }))
    },
    ToolBack: $ => $.evolve({ form: null, result: null, error: '' }).run(HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused())),
    // The form stays open with its result: the same action can run again with other values.
    ToolAnswered: ($, { result }) => $.evolve({ running: false, result }),
    ToolFailed: ($, { message }) =>
      $.model.form === null ? $.evolve({ running: false, error: message }) : $.evolve({ running: false, form: { ...$.model.form, error: message } }),
    Focused: $ => $,
  },
  subscriptions: () => [Subscription.make('commands', commandChanges)],
  view: (h, model) => {
    const rows = paletteRows(model, h.props.context)
    const active = activeKey(model, rows)
    const move = (delta: number) => {
      const key = PaletteRows.nextKey(rows, active, delta)
      return key === '' ? undefined : PaletteMessage.Moved({ key })
    }
    // DSH's Ask DSH: the query becomes a new thread's first message, in its box for the person to send.
    const ask = PaletteMessage.Ran({ command: { id: 'page.thread.new', input: { draft: model.query.trim() } } })
    /** A row runs its command, or opens its nested page (Linear's `Change theme…`). */
    const chose = (row: BoundPaletteRow) => {
      if (row.fills !== undefined) return PaletteMessage.PrefixPicked({ prefix: row.fills })
      return row.opens === undefined ? PaletteMessage.Ran({ command: row.command }) : PaletteMessage.PageOpened({ page: row.opens, title: row.label })
    }
    const ranOf = (key: string) => {
      const row = rows.find(candidate => candidate.key === key)
      return row === undefined ? undefined : chose(row)
    }

    const apple = isApple()
    const typed = model.query.trim()

    /** The label with the characters the query matched marked, as Linear's menu highlights them. */
    const labelView = (label: string) => {
      const hits = new Set(typed === '' ? [] : fuzzyMatches(typed, label))
      if (hits.size === 0) return h.span.class(styles.label).children(label)
      return h.span
        .class(styles.label)
        .children(...[...label].map((character, index) => (hits.has(index) ? h.mark.class(styles.match).children(character) : character)))
    }

    /** A scope row's state, as DSH's thread rows draw it: a ring while working, a dot while waiting, × failed, ✓ done. */
    const stateView = (state: string) =>
      h.span
        .class(styles.state)
        .attr('data-state', state === '' ? 'none' : state)
        .attr('aria-hidden', 'true')
        .children(state === 'failed' ? '×' : state === 'done' ? '✓' : '')

    /**
     * The page-wide key that runs the row's command, at the row's far end: two caps and a word for a sequence ("G then
     * N"), and the binding (`data-row-keys`) for a reader that wants the label alone.
     */
    const keysView = (shortcut: Shortcut | undefined) =>
      shortcut === undefined
        ? []
        : [
            h.span
              .class(styles.keys)
              .attr('data-row-keys', bindingOf(shortcut))
              .attr('aria-label', `Shortcut ${shortcut.keys.join(shortcut.sequence === true ? ' then ' : ' ')}`)
              .children(
                ...shortcut.keys.flatMap((key, index) => [
                  ...(index > 0 && shortcut.sequence === true ? [h.span.class(styles.keysThen).children('then')] : []),
                  h.kbd.class(styles.key).children(keyLabel(key, apple)),
                ]),
              ),
          ]

    const rowView = (row: BoundPaletteRow) => {
      const shortcut = shortcutFor(row.command.id)
      return h.button
        .key(row.key)
        .attr('type', 'button')
        .class(styles.row)
        .attr('role', 'option')
        .attr('id', `palette-row-${row.key}`)
        .attr('data-value', row.key)
        .attr('data-active', row.key === active ? 'true' : 'false')
        .attr('aria-selected', row.key === active ? 'true' : 'false')
        .attr('aria-keyshortcuts', shortcut === undefined ? undefined : WebKeys.ariaKeys(bindingOf(shortcut), apple))
        .on('click', chose(row))
        .children(
          ...(row.state === undefined ? [] : [stateView(row.state)]),
          h.span
            .class(styles.lines)
            .children(labelView(row.label), ...(row.description === '' ? [] : [h.span.class(classes(styles.description, truncate)).children(row.description)])),
          ...(row.fills === undefined ? keysView(shortcut) : [h.kbd.class(styles.key).children(row.fills)]),
          ...(row.opens === undefined ? [] : [h.span.class(styles.chevron).attr('aria-hidden', 'true').children('›')]),
        )
    }

    /** Consecutive rows of one group under one heading, in the rows' own (keyboard) order. */
    const sections = rows.reduce<Array<{ readonly heading: string; readonly rows: Array<BoundPaletteRow> }>>((found, row) => {
      const last = found.at(-1)
      if (last !== undefined && last.heading === row.group) last.rows.push(row)
      else found.push({ heading: row.group, rows: [row] })
      return found
    }, [])

    const scopes = model.scoped.scopes
    const chosenScope = scopes.find(scope => scope.id === model.scope)
    const emptyText = () => {
      if (model.loading) return 'Searching…'
      if (chosenScope !== undefined && typed === '') return `Type to search ${chosenScope.title.toLowerCase()}.`
      return chosenScope === undefined ? 'No commands or threads match.' : `No ${chosenScope.title.toLowerCase()} match.`
    }

    const listView = () =>
      h.div
        .attr('id', 'palette-list')
        .class(styles.list)
        .attr('role', 'listbox')
        .attr('aria-label', chosenScope?.title ?? 'Commands')
        .children(
          ...sections.flatMap(section => [
            h.p.class(overlayStyles.heading).children(section.heading),
            h.div.class(overlayStyles.group).children(...section.rows.map(rowView)),
          ]),
          ...(rows.length === 0 ? [h.p.attr('id', 'palette-empty').class(overlayStyles.empty).children(emptyText())] : []),
        )

    const tabId = (id: string) => {
      if (id === everything) return 'everything'
      if (id === commandsOnly) return 'commands'
      return id.startsWith('page:') ? 'page' : id.replace(/[^A-Za-z0-9_-]/gu, '-')
    }

    /** DSH's tabs over the rows: Everything, then each scope a plugin contributes, in its rank order, with its prefix. */
    const tab = (id: string, title: string, prefix?: string) =>
      h.button
        .key(`tab:${id}`)
        .attr('type', 'button')
        .attr('role', 'tab')
        .attr('id', `palette-tab-${tabId(id)}`)
        .attr('aria-selected', model.scope === id ? 'true' : 'false')
        .attr('aria-controls', 'palette-list')
        .class(styles.tab)
        .on('click', PaletteMessage.ScopeChosen({ scope: id }))
        .children(title, ...(prefix === undefined ? [] : [h.span.class(styles.tabPrefix).attr('aria-hidden', 'true').children(prefix)]))

    const tabsView = () =>
      h.div.class(styles.tabsRow).children(
        h.div
          .attr('role', 'tablist')
          .attr('aria-label', 'Search in')
          .class(styles.tabs)
          .children(
            tab(everything, 'Everything'),
            ...scopes.map(scope => tab(scope.id, scope.title, scope.prefix === undefined ? undefined : `${scope.prefix}:`)),
            ...(model.scope === commandsOnly ? [tab(commandsOnly, 'Commands', commandsOnly)] : []),
            ...(model.scope.startsWith('page:') ? [tab(model.scope, model.pageTitle)] : []),
          ),
        h.button
          .attr('type', 'button')
          .attr('id', 'palette-prefixes')
          .class(styles.prefixesButton)
          .attr('aria-expanded', typed === PaletteScopes.help ? 'true' : 'false')
          .attr('aria-controls', 'palette-list')
          .on('click', PaletteMessage.PrefixPicked({ prefix: PaletteScopes.help }))
          .children(h.kbd.class(styles.key).children('?'), h.span.class(styles.hideOnPhone).children('Prefixes')),
      )

    /** The empty palette's one line of prefixes (VS Code's Quick Open hint, DSH's prefix line): a press types one. */
    const prefixHintView = () =>
      h.div
        .attr('id', 'palette-prefix-hint')
        .class(styles.prefixHint)
        .children(
          ...PaletteScopes.prefixes(scopes).map(entry =>
            h.button
              .key(`hint:${entry.prefix}`)
              .attr('type', 'button')
              .attr('aria-label', `${entry.title}: type ${entry.prefix}`)
              .class(styles.prefixPick)
              .on('click', PaletteMessage.PrefixPicked({ prefix: entry.prefix }))
              .children(h.kbd.class(styles.key).children(entry.prefix), h.span.class(styles.hideOnPhone).children(entry.title)),
          ),
        )

    /** The keys this list answers, as DSH's footer names them. */
    const footerView = () =>
      h.div
        .attr('id', 'palette-footer')
        .class(styles.footer)
        .attr('aria-hidden', 'true')
        .children(
          h.span.class(styles.hint).children(h.kbd.class(styles.key).children('↑'), h.kbd.class(styles.key).children('↓'), 'Navigate'),
          h.span.class(styles.hint).children(h.kbd.class(styles.key).children('Enter'), 'Open'),
          ...(model.scope === everything ? [] : [h.span.class(styles.hint).children(h.kbd.class(styles.key).children('⌫'), 'Everything')]),
          h.span.class(styles.hint).children(h.kbd.class(styles.key).children('Esc'), 'Close'),
        )

    const controlOf = (form: ToolForm, field: FieldSpec) => {
      const id = fieldId(field)
      const value = form.values[field.flag] ?? ''
      if (field.type === 'boolean')
        return h.input
          .attr('type', 'checkbox')
          .attr('id', id)
          .attr('aria-label', field.flag)
          .checked(value === 'true')
          .on('click', PaletteMessage.ToolEdited({ key: field.flag, value: value === 'true' ? '' : 'true' }))
      if (field.type === 'choice')
        return SelectField(h, {
          key: id,
          props: {
            id,
            label: field.flag,
            value,
            options: [{ value: '', label: '(default)' }, ...field.choices.map(choice => ({ value: choice, label: choice }))],
            wide: true,
          },
          onEmit: { Changed: ({ value: next }) => PaletteMessage.ToolEdited({ key: field.flag, value: next }) },
        })
      if (field.type === 'json' || field.repeated)
        return h.textarea
          .attr('id', id)
          .attr('aria-label', field.flag)
          .class(styles.control)
          .attr('rows', '2')
          .value(value)
          .on('input', ({ value: next }) => PaletteMessage.ToolEdited({ key: field.flag, value: next }))
      return h.input
        .attr('type', field.type === 'string' ? 'text' : 'number')
        .attr('id', id)
        .attr('aria-label', field.flag)
        .class(styles.control)
        .value(value)
        .on('input', ({ value: next }) => PaletteMessage.ToolEdited({ key: field.flag, value: next }))
    }

    const resultView = (result: ToolResult) =>
      h.div
        .attr('id', 'tool-result')
        .attr('role', 'status')
        .children(
          ...(result.columns.length === 0
            ? []
            : [
                h.table
                  .class(styles.table)
                  .children(
                    h.thead.children(h.tr.children(...result.columns.map(column => h.th.children(column)))),
                    h.tbody.children(...result.rows.map(row => h.tr.children(...row.map(cell => h.td.children(cell))))),
                  ),
              ]),
          ...(result.lines.length === 0
            ? []
            : [
                h.pre
                  .class(styles.output)
                  .children(...result.lines.map(line => (line.status ? h.span.class(styles.status) : h.span).children(`${line.text}\n`))),
              ]),
        )

    const formView = (form: ToolForm, tool: PaletteTool) => {
      const body = loadedPaletteTools()
      const fields = body === undefined ? [] : body.formFields(tool)
      return h.form
        .attr('id', 'tool-form')
        .class(styles.form)
        .attr('data-operation', tool.operation)
        .on('submit', PaletteMessage.ToolSubmitted())
        .onMount(FocusFirstField({}).pipe(Mount.map(() => Component.noop)))
        .children(
          h.p.class(styles.title).children(tool.title ?? tool.operation),
          h.p.class(styles.formDescription).children(tool.description),
          ...fields.map(field => h.label.class(styles.field).children(h.span.children(`${field.flag}${field.required ? ' *' : ''}`), controlOf(form, field))),
          ...(body !== undefined && body.isDestructive(tool)
            ? [
                h.label
                  .class(styles.confirm)
                  .children(
                    h.input.attr('type', 'checkbox').attr('id', 'tool-confirm').checked(form.confirmed).on('click', PaletteMessage.ToolConfirmed()),
                    h.span.children('Confirm'),
                  ),
              ]
            : []),
          ...(form.error === '' ? [] : [h.p.class(inlineError).attr('role', 'alert').children(form.error)]),
          h.div.class(styles.actions).children(
            h.button
              .attr('id', 'tool-run')
              .class(styles.button)
              .attr('type', 'submit')
              .disabled(model.running)
              .children(model.running ? 'Running…' : 'Run'),
            h.button.attr('id', 'tool-back').class(styles.button).attr('type', 'button').on('click', PaletteMessage.ToolBack()).children('Back'),
          ),
          ...(model.result === null || model.result.operation !== tool.operation ? [] : [resultView(model.result)]),
        )
    }

    const chosen = model.form === null ? undefined : model.tools.find(tool => tool.operation === model.form?.operation)
    return h.div
      .attr('id', 'palette-body')
      .class(styles.body)
      .children(
        h.div.class(styles.searchRow).children(
          h.span.class(iconMasks.search).attr('aria-hidden', 'true'),
          h.input
            .ref(PaletteInput)
            .attr('id', 'palette-input')
            .class(styles.input)
            .attr('type', 'text')
            .attr('aria-label', chosenScope === undefined ? 'Search commands and threads' : `Search ${chosenScope.title.toLowerCase()}`)
            .attr('role', 'combobox')
            .attr('aria-expanded', 'true')
            .attr('aria-controls', 'palette-list')
            .attr('aria-activedescendant', active === '' ? '' : `palette-row-${active}`)
            .attr('placeholder', chosenScope === undefined ? 'Search threads, messages and commands…' : `Search ${chosenScope.title.toLowerCase()}…`)
            .value(model.query)
            .on('input', ({ value }) => PaletteMessage.Typed({ value }))
            .on(
              'keydown',
              ({ key }) => {
                if (key === 'ArrowDown') return move(1)
                if (key === 'ArrowUp') return move(-1)
                if (key === 'Enter') return ranOf(active)
                if (key === 'Escape') return PaletteMessage.Closed()
                // An empty field leaves Tab to the page: the focus moves on, to Ask the agent first.
                if (key === 'Tab' && typed !== '') return ask
                // Backspace in an empty field leaves the tab for Everything, as Raycast and Linear leave a nested page.
                if (key === 'Backspace' && model.query === '' && model.scope !== everything) return PaletteMessage.ScopeChosen({ scope: everything })
                return undefined
              },
              { preventDefault: true },
            ),
          h.button
            .attr('type', 'button')
            .attr('id', 'palette-ask')
            .class(styles.ask)
            .on('click', ask)
            .children(h.span.children('Ask the agent'), h.kbd.class(classes(styles.key, styles.hideOnPhone)).children('Tab')),
        ),
        ...(model.form !== null && chosen !== undefined
          ? [formView(model.form, chosen)]
          : [tabsView(), listView(), ...(model.query === '' && model.scope === everything ? [prefixHintView()] : [])]),
        model.error === ''
          ? h.p.attr('id', 'palette-error').children('')
          : h.p.attr('id', 'palette-error').class(inlineError).attr('role', 'alert').children(model.error),
        footerView(),
      )
  },
})

/** The palette on Effect UI: its Commands read through the page's connection, provided by the island at mount. */
export const PaletteBody = PaletteNoDeps.pipe(Component.provide([LoadActions.layer, LoadTools.layer, ReadScopes.layer, RunTool.layer, ReadRows.layer]))
