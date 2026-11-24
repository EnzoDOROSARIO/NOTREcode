import { ThreadSearchHit } from '@maocode/threads/contracts'
import { Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { classes, inlineError, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { fuzzyRank } from '../fuzzy.ts'
import { icon } from '../icons.ts'
import { overlayStyles } from './overlay-styles.ts'
import { loadedPaletteTools, PaletteTool, ToolForm, ToolResult } from './palette-tools.ts'

/** Every action the palette lists: shell transitions, the picker, and the kernel writes the shell answers. */
export const PaletteAction = Schema.Union([
  Schema.TaggedStruct('NewThread', {}),
  Schema.TaggedStruct('SwitchThread', { threadId: Schema.String, title: Schema.String }),
  Schema.TaggedStruct('OpenSettings', {}),
  /** Settings › Profile: the active profile, where it came from, the others to switch to. */
  Schema.TaggedStruct('OpenProfiles', {}),
  /** A scheme (`system`, `light`, `dark`) or a built-in theme for the page and the installation (`web.theme`). */
  Schema.TaggedStruct('SetTheme', {
    mode: Schema.optionalKey(Schema.Literals(['system', 'light', 'dark'])),
    name: Schema.optionalKey(Schema.Literals(['default', 'warm', 'contrast'])),
  }),
  Schema.TaggedStruct('ChangeModel', {}),
  Schema.TaggedStruct('Approve', { runId: Schema.String, approval: Schema.String }),
  Schema.TaggedStruct('Reject', { runId: Schema.String, approval: Schema.String }),
  Schema.TaggedStruct('Interrupt', { runId: Schema.String }),
  Schema.TaggedStruct('AcceptReview', { reviewId: Schema.String }),
  Schema.TaggedStruct('RejectReview', { reviewId: Schema.String }),
  Schema.TaggedStruct('ResumeBudget', { budgetId: Schema.String }),
  Schema.TaggedStruct('WakeMe', { threadId: Schema.String }),
  /** An exposed operation from `tools.list`: opens its form. */
  Schema.TaggedStruct('OpenTool', { operation: Schema.String }),
  /** Calls the exposed operation with the input its form stands for. */
  Schema.TaggedStruct('RunTool', { operation: Schema.String, input: Schema.Json }),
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
}

export interface PaletteRow {
  readonly key: string
  readonly label: string
  readonly description: string
  readonly keywords: string
  readonly action: PaletteAction
}

const actionRows = (context: PaletteContext): ReadonlyArray<PaletteRow> => {
  const rows: Array<PaletteRow> = [
    { key: 'action:new-thread', label: 'New thread', description: '', keywords: 'create compose conversation', action: { _tag: 'NewThread' } },
    {
      key: 'action:change-model',
      label: 'Change agent or model',
      description: '',
      keywords: 'model agent picker switch',
      action: { _tag: 'ChangeModel' },
    },
    { key: 'action:open-settings', label: 'Open settings', description: '', keywords: 'plugins usage preferences', action: { _tag: 'OpenSettings' } },
  ]
  if (context.pendingApproval !== null) {
    const { runId, approval } = context.pendingApproval
    rows.push({
      key: 'action:approve',
      label: 'Approve pending tool call',
      description: '',
      keywords: 'allow accept',
      action: { _tag: 'Approve', runId, approval },
    })
    rows.push({
      key: 'action:reject',
      label: 'Reject pending tool call',
      description: '',
      keywords: 'deny decline',
      action: { _tag: 'Reject', runId, approval },
    })
  }
  if (context.pendingReview !== null) {
    const { reviewId } = context.pendingReview
    rows.push({
      key: 'action:accept-review',
      label: 'Accept review',
      description: '',
      keywords: 'approve merge land',
      action: { _tag: 'AcceptReview', reviewId },
    })
    rows.push({
      key: 'action:reject-review',
      label: 'Reject review',
      description: '',
      keywords: 'deny decline discard',
      action: { _tag: 'RejectReview', reviewId },
    })
  }
  for (const held of context.heldBudgets)
    rows.push({
      key: `action:resume-budget:${held.budgetId}`,
      label: `Resume runs held by ${held.budgetId}`,
      description: `${held.runs} run${held.runs === 1 ? '' : 's'} held`,
      keywords: 'budget continue unpause spend',
      action: { _tag: 'ResumeBudget', budgetId: held.budgetId },
    })
  if (context.threadId !== '')
    rows.push({
      key: 'action:wake-me',
      label: 'Wake me when…',
      description: '',
      keywords: 'notify trigger ci pr timer',
      action: { _tag: 'WakeMe', threadId: context.threadId },
    })
  if (context.busy && context.runId !== '') {
    rows.push({
      key: 'action:interrupt',
      label: 'Interrupt turn',
      description: '',
      keywords: 'stop cancel',
      action: { _tag: 'Interrupt', runId: context.runId },
    })
  }
  return rows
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
 * The theme switch and the profile picker as actions; listed for a query only ("dark", "theme", "profile"), so the
 * resting list stays short.
 */
const themeRows: ReadonlyArray<PaletteRow> = [
  { key: 'action:theme-light', label: 'Theme: light', description: '', keywords: 'appearance color scheme day', action: { _tag: 'SetTheme', mode: 'light' } },
  { key: 'action:theme-dark', label: 'Theme: dark', description: '', keywords: 'appearance color scheme night', action: { _tag: 'SetTheme', mode: 'dark' } },
  {
    key: 'action:theme-system',
    label: 'Theme: follow the system',
    description: '',
    keywords: 'appearance color scheme auto os',
    action: { _tag: 'SetTheme', mode: 'system' },
  },
  {
    key: 'action:theme-default',
    label: 'Theme: graphite',
    description: '',
    keywords: 'appearance default palette',
    action: { _tag: 'SetTheme', name: 'default' },
  },
  { key: 'action:theme-warm', label: 'Theme: warm', description: '', keywords: 'appearance palette stone', action: { _tag: 'SetTheme', name: 'warm' } },
  { key: 'action:profiles', label: 'Switch profile', description: '', keywords: 'user person minimal full', action: { _tag: 'OpenProfiles' } },
  {
    key: 'action:theme-contrast',
    label: 'Theme: high contrast',
    description: '',
    keywords: 'appearance accessibility palette',
    action: { _tag: 'SetTheme', name: 'contrast' },
  },
]

/** A generated action per exposed operation, labelled by its title or id, searchable by its description. */
const toolRows = (tools: ReadonlyArray<PaletteTool>): ReadonlyArray<PaletteRow> =>
  tools.map(tool => ({
    key: `tool:${tool.operation}`,
    label: tool.title ?? tool.operation,
    description: tool.description,
    // Ranked by the id's words and the title: a description match ranks everything that mentions a word.
    keywords: `${tool.operation.replaceAll('.', ' ')} ${tool.operation} ${tool.title ?? ''}`,
    action: { _tag: 'OpenTool', operation: tool.operation },
  }))

const threadRows = (hits: ReadonlyArray<ThreadSearchHit>): ReadonlyArray<PaletteRow> =>
  hits.map(hit => ({
    key: `thread:${hit.thread.id}`,
    label: hit.thread.title,
    description: hit.snippet,
    keywords: '',
    action: { _tag: 'SwitchThread', threadId: hit.thread.id, title: hit.thread.title },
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
  }): ReadonlyArray<PaletteRow> {
    const query = input.query.trim()
    // The theme actions rank with the curated ones ("dark" finds "Theme: dark" first), but only for a query whose
    // every word starts one of theirs: a subsequence would offer "Theme: follow the system" for most queries.
    const themes = query === '' ? [] : themeRows.filter(row => wordsStart(query, `${row.label} ${row.keywords}`))
    const actions = fuzzyRank([...actionRows(input.context), ...themes], query, row => `${row.label} ${row.keywords}`)
    if (query === '') return actions
    // The curated actions stay on top; every exposed operation follows, then the threads.
    const tools = fuzzyRank(toolRows(input.tools ?? []), query, row => row.keywords)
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
  const rows = Palette.rows({ query: model.query, hits: model.hits, context: options.context, tools: model.tools })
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
