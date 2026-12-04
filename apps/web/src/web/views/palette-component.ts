import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import type { FieldSpec } from '@maocode/runtime-contracts/schema-fields'
import { ThreadSearchHit, threadsSearch } from '@maocode/threads/contracts'
import { SelectField } from '@maocode/web-plugin/select-field'
import { Duration, Effect, Queue, Schema, Stream } from 'effect'
import { classes, inlineError, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { KernelClient } from '../kernel-client.ts'
import { pageRegistry } from '../shell/page-registry.ts'
import { overlayStyles } from './overlay-styles.ts'
import { loadedShellActions, loadShellActions, Palette, PaletteContext } from './palette.ts'
import { type BoundPaletteRow, WebCommands } from '../ui-control/commands.ts'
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
  FoundHits: { hits: Schema.Array(ThreadSearchHit) },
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

/** Typing restarts the run, so the delay debounces: only the query that rests for 150 ms reaches the kernel. */
export class SearchThreads extends Command.Service<SearchThreads>()('palette/SearchThreads', {
  args: { query: Schema.String },
  success: PaletteMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ query }: { readonly query: string }) =>
        Effect.sleep(Duration.millis(150)).pipe(
          Effect.andThen(client.invoke(threadsSearch, { query, limit: 6 })),
          Effect.map(result => PaletteMessage.FoundHits({ hits: result.hits })),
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
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 'px',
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
  description: css.class({ maxWidth: '100%', color: 'fg-subtle', fontSize: 'xs' }),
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
  hits: Schema.Array(ThreadSearchHit),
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
 * (`Palette.rows`). The context is the live prop, never a copy taken at open: a plugin panel that registers while the
 * palette is open (the plugins' UI loads after boot) gets its row without the query changing.
 */
export const paletteRows = (model: PaletteModel, context: PaletteContext): ReadonlyArray<BoundPaletteRow> =>
  WebCommands.rows(
    Palette.rows({ query: model.query, hits: model.hits, context, tools: model.tools, actions: loadedShellActions() ?? [], queried: model.queried }),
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
      hits: [],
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
    const search = query.trim() === '' ? [] : [SearchThreads.make({ query: query.trim() })]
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
    Typed: ($, { value }) => {
      const typed = $.evolve({ query: value, active: '', hits: [], loading: value.trim() !== '', error: '' })
      const rows = rowReads(typed.model, $.props.context)
      const next = typed.evolve({ asked: rows.asked }).run(...rows.commands)
      return value.trim() === '' ? next : next.run(SearchThreads.make({ query: value.trim() }))
    },
    Moved: ($, { key }) => $.evolve({ active: key }),
    // A row is the command it names (`ui-control/commands.ts`): the shell runs it through the page's controller, so a
    // row that opens an operation's form is `page.palette.tool` and this body remounts on the seed with the form.
    Ran: ($, { command }) => $.emit(PaletteEvents.Ran({ command })),
    Closed: $ => $.emit(PaletteEvents.Closed()),
    FoundHits: ($, { hits }) => $.evolve({ hits, loading: false, error: '' }),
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
      const key = Palette.nextKey(rows, active, delta)
      return key === '' ? undefined : PaletteMessage.Moved({ key })
    }
    const ranOf = (key: string) => {
      const command = rows.find(row => row.key === key)?.command
      return command === undefined ? undefined : PaletteMessage.Ran({ command })
    }

    const rowView = (row: BoundPaletteRow) =>
      h.button
        .key(row.key)
        .attr('type', 'button')
        .class(styles.row)
        .attr('role', 'option')
        .attr('data-value', row.key)
        .attr('data-active', row.key === active ? 'true' : 'false')
        .attr('aria-selected', row.key === active ? 'true' : 'false')
        .on('click', PaletteMessage.Ran({ command: row.command }))
        .children(
          h.span.children(row.label),
          ...(row.description === '' ? [] : [h.span.class(classes(styles.description, truncate)).children(row.description)]),
        )

    const section = (heading: string, listed: ReadonlyArray<BoundPaletteRow>) =>
      listed.length === 0 ? [] : [h.p.class(overlayStyles.heading).children(heading), h.div.class(overlayStyles.group).children(...listed.map(rowView))]

    const listView = () =>
      h.div
        .attr('id', 'palette-list')
        .class(styles.list)
        .attr('role', 'listbox')
        .attr('aria-label', 'Commands')
        .children(
          ...section(
            'Actions',
            rows.filter(row => row.key.startsWith('action:')),
          ),
          ...section(
            'Operations',
            rows.filter(row => row.key.startsWith('tool:')),
          ),
          ...section(
            'Threads',
            rows.filter(row => row.key.startsWith('thread:')),
          ),
          ...(rows.length === 0
            ? [
                h.p
                  .attr('id', 'palette-empty')
                  .class(overlayStyles.empty)
                  .children(model.loading ? 'Searching…' : 'No commands or threads match.'),
              ]
            : []),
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
            .attr('aria-label', 'Search commands and threads')
            .attr('placeholder', 'Search commands or threads')
            .value(model.query)
            .on('input', ({ value }) => PaletteMessage.Typed({ value }))
            .on(
              'keydown',
              ({ key }) => {
                if (key === 'ArrowDown') return move(1)
                if (key === 'ArrowUp') return move(-1)
                if (key === 'Enter') return ranOf(active)
                if (key === 'Escape') return PaletteMessage.Closed()
                return undefined
              },
              { preventDefault: true },
            ),
        ),
        model.form !== null && chosen !== undefined ? formView(model.form, chosen) : listView(),
        model.error === ''
          ? h.p.attr('id', 'palette-error').children('')
          : h.p.attr('id', 'palette-error').class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** The palette on Effect UI: its Commands read through the page's connection, provided by the island at mount. */
export const PaletteBody = PaletteNoDeps.pipe(Component.provide([LoadActions.layer, LoadTools.layer, SearchThreads.layer, RunTool.layer, ReadRows.layer]))
