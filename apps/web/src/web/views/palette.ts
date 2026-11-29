import { ThreadSearchHit } from '@maocode/threads/contracts'
import { Effect, Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { classes, inlineError, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { fuzzyRank } from '../fuzzy.ts'
import { icon } from '../icons.ts'
import { overlayStyles } from './overlay-styles.ts'
import { loadedPaletteTools, PaletteTool, ToolForm, ToolResult } from './palette-tools.ts'
import type { PaletteQuery, ShellAction } from '../shell-actions.ts'

let loadedActions: ReadonlyArray<ShellAction> | undefined

/**
 * Fetches the shell actions once (`shell-actions.ts`, a lazy chunk shared with the WebMCP glue): the shell asks right
 * after boot, so the palette's rows are here before the first ⌘K without their Schemas and texts in the entry.
 */
export const loadShellActions: Effect.Effect<ReadonlyArray<ShellAction>> = Effect.suspend(() =>
  loadedActions === undefined
    ? Effect.promise(() => import('../shell-actions.ts')).pipe(
        Effect.map(chunk => [...chunk.shellActions, chunk.panelOpenAction]),
        Effect.tap(actions => Effect.sync(() => (loadedActions = actions))),
      )
    : Effect.succeed(loadedActions),
)

/** The shell actions if they arrived already. */
export const loadedShellActions = (): ReadonlyArray<ShellAction> | undefined => loadedActions

/** Every action a palette row or a page action runs: shell transitions, the picker, and the kernel writes the shell answers. */
export const PaletteAction = Schema.Union([
  Schema.TaggedStruct('NewThread', {}),
  Schema.TaggedStruct('SwitchThread', { threadId: Schema.String, title: Schema.String }),
  /** Settings › Profile: the active profile, where it came from, the others to switch to. */
  Schema.TaggedStruct('OpenProfiles', {}),
  Schema.TaggedStruct('ChangeModel', {}),
  // `correlationId`: the WebMCP call that asked (`webmcp:page.<name>:<n>`), carried by the kernel call.
  Schema.TaggedStruct('Approve', { runId: Schema.String, approval: Schema.String, correlationId: Schema.optionalKey(Schema.String) }),
  Schema.TaggedStruct('Reject', { runId: Schema.String, approval: Schema.String, correlationId: Schema.optionalKey(Schema.String) }),
  Schema.TaggedStruct('Interrupt', { runId: Schema.String, correlationId: Schema.optionalKey(Schema.String) }),
  Schema.TaggedStruct('ResumeBudget', { budgetId: Schema.String, correlationId: Schema.optionalKey(Schema.String) }),
  /** An exposed operation from `tools.list`: opens its form. */
  Schema.TaggedStruct('OpenTool', { operation: Schema.String }),
  /** Calls the exposed operation with the input its form stands for. */
  Schema.TaggedStruct('RunTool', { operation: Schema.String, input: Schema.Json }),
  /** A shell action (`shell-actions.ts`, the same declaration WebMCP registers as `page.<name>`) with its input. */
  Schema.TaggedStruct('Page', { name: Schema.String, input: Schema.Json }),
])
export type PaletteAction = typeof PaletteAction.Type

export const PaletteState = Schema.Struct({
  open: Schema.Boolean,
  query: Schema.String,
  /** The row the keys highlight; empty means the first one. */
  active: Schema.String,
  hits: Schema.Array(ThreadSearchHit),
  loading: Schema.Boolean,
  answering: Schema.Boolean,
  error: Schema.String,
  /** What `tools.list` offered when the palette opened: one generated action per exposed operation. */
  tools: Schema.Array(PaletteTool),
  /** The generated action being filled in; `null` lists the rows. */
  form: Schema.NullOr(ToolForm),
  result: Schema.NullOr(ToolResult),
})
export type PaletteState = typeof PaletteState.Type

export const paletteInitial: PaletteState = {
  open: false,
  query: '',
  active: '',
  hits: [],
  loading: false,
  answering: false,
  error: '',
  tools: [],
  form: null,
  result: null,
}

export interface PaletteContext {
  readonly threadId: string
  readonly runId: string
  readonly busy: boolean
  readonly pendingApproval: { readonly runId: string; readonly approval: string } | null
  /** The thread's review waiting for a decision. */
  readonly pendingReview: { readonly reviewId: string } | null
  /** Budgets holding runs (paused or refused), with how many. */
  readonly heldBudgets: ReadonlyArray<{ readonly budgetId: string; readonly runs: number }>
  /** A thread tab (or the new-thread page) with its message box is focused. */
  readonly composerOpen: boolean
  /** Its message box holds text or files to send. */
  readonly canSend: boolean
  /** It takes another file now (no turn running, under the file limit). */
  readonly canAttach: boolean
  /** Panel kinds currently contributed by plugins. */
  readonly pluginPanels: ReadonlyArray<string>
}

export interface PaletteRow {
  readonly key: string
  readonly label: string
  readonly description: string
  readonly keywords: string
  readonly action: PaletteAction
}

const wordsStart = (query: string, text: string) => {
  const words = text.toLowerCase().split(/[^a-z0-9]+/u)
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(part => part !== '')
    .every(part => words.some(word => word.startsWith(part)))
}

/**
 * The shell actions' rows for this context. A row marked `onQuery` (the theme switch, the profile picker) is listed
 * only for a query whose every word starts one of its own ("dark", "theme", "profile"): a subsequence would offer
 * "Theme: follow the system" for most queries, and the resting list stays short.
 */
const actionRows = (actions: ReadonlyArray<ShellAction>, query: PaletteQuery): ReadonlyArray<PaletteRow> =>
  actions.flatMap(action =>
    action
      .palette(query)
      .filter(entry => entry.onQuery !== true || (query.query.trim() !== '' && wordsStart(query.query.trim(), `${entry.label} ${entry.keywords}`)))
      .map(entry => ({
        key: `action:${action.name}${entry.key === undefined ? '' : `:${entry.key}`}`,
        label: entry.label,
        description: entry.description ?? '',
        keywords: entry.keywords,
        action: { _tag: 'Page', name: action.name, input: entry.input },
      })),
  )

const readableWords = (id: string) => id.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/[._-]+/gu, ' ')
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const toolTitle = (operation: string) =>
  operation
    .split('.')
    .map(part => capitalize(readableWords(part)))
    .join(': ')

const toolDescription = (tool: PaletteTool): string => {
  if (tool.description === tool.operation) return ''
  const first = tool.description.split(/(?<=\.)\s+|\bRuns only when\b/iu)[0]?.trim() ?? ''
  return first.length <= 120 ? first : `${first.slice(0, 117).replace(/\s+\S*$/u, '')}…`
}

const toolRows = (tools: ReadonlyArray<PaletteTool>): ReadonlyArray<PaletteRow> =>
  tools.map(tool => ({
    key: `tool:${tool.operation}`,
    label: tool.title ?? toolTitle(tool.operation),
    description: toolDescription(tool),
    keywords: readableWords(tool.operation),
    action: { _tag: 'OpenTool', operation: tool.operation },
  }))

/**
 * The tools a query names: a word of the query starts a word of the row's label or of its operation id, the id it
 * matches exactly first. A description is a fallback for a word no label starts, not a way in for every row: the
 * subsequence match that fills the mention surfaces lists every operation that spells a query out letter by letter.
 */
const rankTools = (rows: ReadonlyArray<PaletteRow>, query: string, inThread: boolean): ReadonlyArray<PaletteRow> => {
  const normalized = readableWords(query).toLowerCase()
  const rank = (row: PaletteRow) => {
    if (row.keywords.toLowerCase() === normalized) return 3
    if (!wordsStart(normalized, `${row.label} ${row.keywords}`)) return 0
    return inThread && row.key.startsWith('tool:threads.') ? 2 : 1
  }
  const named = rows.filter(row => wordsStart(normalized, `${row.label} ${row.keywords}`))
  if (named.length > 0) return [...named].sort((left, right) => rank(right) - rank(left))
  return rows.filter(row => wordsStart(normalized, row.description))
}

const threadRows = (hits: ReadonlyArray<ThreadSearchHit>): ReadonlyArray<PaletteRow> =>
  hits.map(hit => ({
    key: `thread:${hit.thread.id}`,
    label: hit.thread.title,
    description: hit.snippet,
    keywords: '',
    action: { _tag: 'Page', name: 'thread.open', input: { threadId: hit.thread.id, title: hit.thread.title } },
  }))

/** The palette's rows and keyboard order: its actions, fuzzy-ranked, then the threads `threads.search` found. */
export class Palette {
  /**
   * What the palette lists for a query. A thread row only exists while there is a query, so the resting palette stays a
   * short list of actions.
   */
  static rows(input: {
    readonly query: string
    readonly hits: ReadonlyArray<ThreadSearchHit>
    readonly context: PaletteContext
    readonly tools?: ReadonlyArray<PaletteTool>
    /** The shell actions (`shell-actions.ts`), once their chunk is here. */
    readonly actions?: ReadonlyArray<ShellAction>
  }): ReadonlyArray<PaletteRow> {
    const query = input.query.trim()
    const actions = fuzzyRank(actionRows(input.actions ?? [], { ...input.context, query: input.query }), query, row => `${row.label} ${row.keywords}`)
    if (query === '') return actions
    // The curated actions stay on top; every exposed operation follows, then the threads.
    const tools = rankTools(toolRows(input.tools ?? []), query, input.context.threadId !== '')
    return [...actions, ...tools, ...threadRows(input.hits)]
  }

  /** The key the next arrow press lands on, wrapping; empty when nothing is listed. */
  static nextKey(rows: ReadonlyArray<PaletteRow>, active: string, delta: number): string {
    if (rows.length === 0) return ''
    const current = rows.findIndex(row => row.key === active)
    const index = current === -1 ? (delta > 0 ? 0 : rows.length - 1) : (current + delta + rows.length) % rows.length
    return rows[index]?.key ?? ''
  }
}

export interface PaletteViewOptions<Message> {
  readonly model: PaletteState
  readonly context: PaletteContext
  /** The shell actions (`shell-actions.ts`), once their chunk is here; the page passes them from its own load. */
  readonly actions?: ReadonlyArray<ShellAction>
  readonly onQuery: (query: string) => Message
  readonly onMove: (key: string) => Message
  readonly onRun: (action: PaletteAction) => Message
  readonly onClose: Message
  readonly onToolEdit: (key: string, value: string) => Message
  readonly onToolConfirm: Message
  readonly onToolSubmit: Message
  readonly onToolBack: Message
  /** Plugin controls (`palette.actions`), drawn under the rows by the shell; omitted when nothing is contributed. */
  readonly pluginActions?: Html
}

const styles = {
  panel: css.class({
    position: 'absolute',
    top: '11dvh',
    left: '50%',
    display: 'flex',
    flexDirection: 'column',
    width: 'min(560px, calc(100vw - 32px))',
    maxHeight: 'min(440px, calc(100dvh - 120px))',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'palette',
    transform: 'translateX(-50%)',
    phone: { top: '8px', right: '8px', left: '8px', width: 'auto', maxHeight: '82dvh', transform: 'none' },
  }),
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
    '& > svg': { color: 'fg-subtle' },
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
}

const rowView = <Message>(row: PaletteRow, active: string, onRun: (action: PaletteAction) => Message, h: HtmlBuilder<Message>): Html =>
  h.button(
    [
      h.Class(styles.row),
      h.Role('option'),
      h.DataAttribute('value', row.key),
      h.DataAttribute('active', row.key === active ? 'true' : 'false'),
      h.AriaSelected(row.key === active),
      h.OnClick(onRun(row.action)),
    ],
    [h.span([], [row.label]), ...(row.description === '' ? [] : [h.span([h.Class(classes(styles.description, truncate))], [row.description])])],
  )

/** The command palette panel, drawn by the shell that owns its state; every row is one action. */
export const paletteView = <Message>(options: PaletteViewOptions<Message>, h: HtmlBuilder<Message>): Html => {
  const model = options.model
  if (!model.open) return h.div([h.Hidden(true)], [])
  const rows = Palette.rows({ query: model.query, hits: model.hits, context: options.context, tools: model.tools, actions: options.actions ?? [] })
  const active = rows.some(row => row.key === model.active) ? model.active : (rows[0]?.key ?? '')
  const move = (delta: number) => {
    const key = Palette.nextKey(rows, active, delta)
    return key === '' ? Option.none() : Option.some(options.onMove(key))
  }
  const run = (key: string) => rows.find(row => row.key === key)?.action
  const actions = rows.filter(row => row.key.startsWith('action:'))
  const tools = rows.filter(row => row.key.startsWith('tool:'))
  const threads = rows.filter(row => row.key.startsWith('thread:'))
  const chosen = model.form === null ? undefined : model.tools.find(tool => tool.operation === model.form?.operation)
  const toolsBody = loadedPaletteTools()
  const section = (heading: string, listed: ReadonlyArray<PaletteRow>) =>
    listed.length === 0
      ? []
      : [
          h.p([h.Class(overlayStyles.heading)], [heading]),
          h.div(
            [h.Class(overlayStyles.group)],
            listed.map(row => rowView(row, active, options.onRun, h)),
          ),
        ]
  return h.div(
    [h.Id('palette-layer'), h.Class(overlayStyles.layer)],
    [
      h.div([h.Class(overlayStyles.dimmedBackdrop), h.AriaHidden(true), h.OnClick(options.onClose)], []),
      h.div(
        [
          h.Id('palette'),
          h.Class(styles.panel),
          h.Role('dialog'),
          h.AriaLabel('Commands'),
          h.OnKeyDownPreventDefault(key => (key === 'Escape' ? Option.some(options.onClose) : Option.none())),
        ],
        [
          h.div(
            [h.Class(styles.searchRow)],
            [
              icon('search', h, 'sm'),
              h.input([
                h.Id('palette-input'),
                h.Class(styles.input),
                h.Type('text'),
                // Every path that opens the list (the chip, ⌘K and  in the composer) starts in this field.
                h.Autofocus(true),
                h.AriaLabel('Search commands and threads'),
                h.Placeholder('Search commands or threads'),
                h.Value(model.query),
                h.OnInput(value => options.onQuery(value)),
                h.OnKeyDownPreventDefault(key => {
                  if (key === 'ArrowDown') return move(1)
                  if (key === 'ArrowUp') return move(-1)
                  if (key === 'Enter') {
                    const action = run(active)
                    return action === undefined ? Option.none() : Option.some(options.onRun(action))
                  }
                  return Option.none()
                }),
              ]),
            ],
          ),
          chosen !== undefined && model.form !== null && toolsBody !== undefined
            ? toolsBody.formView(
                {
                  tool: chosen,
                  form: model.form,
                  result: model.result,
                  running: model.answering,
                  onEdit: options.onToolEdit,
                  onToggleConfirm: options.onToolConfirm,
                  onRun: options.onToolSubmit,
                  onBack: options.onToolBack,
                },
                h,
              )
            : h.div(
                [h.Id('palette-list'), h.Class(styles.list), h.Role('listbox'), h.AriaLabel('Commands')],
                [
                  ...section('Actions', actions),
                  ...section('Operations', tools),
                  ...section('Threads', threads),
                  rows.length === 0
                    ? h.p([h.Id('palette-empty'), h.Class(overlayStyles.empty)], [model.loading ? 'Searching…' : 'No commands or threads match.'])
                    : h.span([], []),
                ],
              ),
          model.form === null ? (options.pluginActions ?? null) : null,
          model.error === '' ? h.p([h.Id('palette-error')], []) : h.p([h.Id('palette-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
        ],
      ),
    ],
  )
}
