import { ThreadSearchHit } from '@maocode/threads/contracts'
import { Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { fuzzyRank } from '../fuzzy.ts'
import { icon } from '../icons.ts'

/** Every action the palette lists: shell transitions, the picker, and the kernel writes the shell answers. */
export const PaletteAction = Schema.Union([
  Schema.TaggedStruct('NewThread', {}),
  Schema.TaggedStruct('SwitchThread', { threadId: Schema.String, title: Schema.String }),
  Schema.TaggedStruct('OpenSettings', {}),
  Schema.TaggedStruct('ChangeModel', {}),
  Schema.TaggedStruct('Approve', { runId: Schema.String, approval: Schema.String }),
  Schema.TaggedStruct('Reject', { runId: Schema.String, approval: Schema.String }),
  Schema.TaggedStruct('Interrupt', { runId: Schema.String }),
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
})
export type PaletteState = typeof PaletteState.Type

export const paletteInitial: PaletteState = { open: false, query: '', active: '', hits: [], loading: false, answering: false, error: '' }

export interface PaletteContext {
  readonly threadId: string
  readonly runId: string
  readonly busy: boolean
  readonly pendingApproval: { readonly runId: string; readonly approval: string } | null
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
  static rows(input: { readonly query: string; readonly hits: ReadonlyArray<ThreadSearchHit>; readonly context: PaletteContext }): ReadonlyArray<PaletteRow> {
    const query = input.query.trim()
    const actions = fuzzyRank(actionRows(input.context), query, row => `${row.label} ${row.keywords}`)
    return [...actions, ...(query === '' ? [] : threadRows(input.hits))]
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
}

const rowView = <Message>(row: PaletteRow, active: string, onRun: (action: PaletteAction) => Message, h: HtmlBuilder<Message>): Html =>
  h.button(
    [
      h.Class(row.description === '' ? 'palette-row' : 'palette-row has-description'),
      h.Role('option'),
      h.DataAttribute('value', row.key),
      h.DataAttribute('active', row.key === active ? 'true' : 'false'),
      h.AriaSelected(row.key === active),
      h.OnClick(onRun(row.action)),
    ],
    [h.span([h.Class('palette-row-label')], [row.label]), ...(row.description === '' ? [] : [h.span([h.Class('palette-row-description')], [row.description])])],
  )

/** The command palette panel, drawn by the shell that owns its state; every row is one action. */
export const paletteView = <Message>(options: PaletteViewOptions<Message>, h: HtmlBuilder<Message>): Html => {
  const model = options.model
  if (!model.open) return h.div([h.Hidden(true)], [])
  const rows = Palette.rows({ query: model.query, hits: model.hits, context: options.context })
  const active = rows.some(row => row.key === model.active) ? model.active : (rows[0]?.key ?? '')
  const move = (delta: number) => {
    const key = Palette.nextKey(rows, active, delta)
    return key === '' ? Option.none() : Option.some(options.onMove(key))
  }
  const run = (key: string) => rows.find(row => row.key === key)?.action
  const actions = rows.filter(row => row.key.startsWith('action:'))
  const threads = rows.filter(row => row.key.startsWith('thread:'))
  const section = (heading: string, listed: ReadonlyArray<PaletteRow>) =>
    listed.length === 0
      ? []
      : [
          h.p([h.Class('palette-heading')], [heading]),
          h.div(
            [h.Class('palette-group')],
            listed.map(row => rowView(row, active, options.onRun, h)),
          ),
        ]
  return h.div(
    [h.Id('palette-layer'), h.Class('overlay palette-layer')],
    [
      h.div([h.Class('overlay-backdrop'), h.AriaHidden(true), h.OnClick(options.onClose)], []),
      h.div(
        [
          h.Id('palette'),
          h.Class('palette'),
          h.Role('dialog'),
          h.AriaLabel('Commands'),
          h.OnKeyDownPreventDefault(key => (key === 'Escape' ? Option.some(options.onClose) : Option.none())),
        ],
        [
          h.div(
            [h.Class('palette-search-row')],
            [
              icon('search', h),
              h.input([
                h.Id('palette-input'),
                h.Class('palette-input'),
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
          h.div(
            [h.Id('palette-list'), h.Class('palette-list'), h.Role('listbox'), h.AriaLabel('Commands')],
            [
              ...section('Actions', actions),
              ...section('Threads', threads),
              rows.length === 0
                ? h.p([h.Id('palette-empty'), h.Class('palette-empty')], [model.loading ? 'Searching…' : 'No commands or threads match.'])
                : h.span([], []),
            ],
          ),
          model.error === '' ? h.p([h.Id('palette-error')], []) : h.p([h.Id('palette-error'), h.Class('inline-error'), h.Role('alert')], [model.error]),
        ],
      ),
    ],
  )
}
