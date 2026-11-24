import { AgentInfo } from '@maocode/agent-loop/contracts'
import { ModelInfo } from '@maocode/models/contracts'
import { Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { classes, inlineError, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { icon } from '../icons.ts'
import { overlayStyles } from './overlay-styles.ts'

/** The picker's state, owned by the shell: the catalog it lists, the query, and the highlighted row. */
export const PickerState = Schema.Struct({
  open: Schema.Boolean,
  query: Schema.String,
  /** The row the keys highlight; empty means the first available one. */
  active: Schema.String,
  agents: Schema.Array(AgentInfo),
  models: Schema.Array(ModelInfo),
  loading: Schema.Boolean,
  error: Schema.String,
})
export type PickerState = typeof PickerState.Type

export const pickerInitial: PickerState = { open: false, query: '', active: '', agents: [], models: [], loading: false, error: '' }

export interface PickerRow {
  readonly key: string
  readonly kind: 'agent' | 'model'
  readonly label: string
  readonly description: string
  readonly agentId: string
  readonly model: string
  readonly available: boolean
}

/** The agent or model a picked row means for the current thread: an agent keeps its own model, a model row keeps the agent. */
export interface PickedChoice {
  readonly agentId: string
  readonly model: string
}

/** Agent and model rows, their keyboard order, and what a picked row means for a thread. */
export class Picker {
  /** One agent or model row: agents first, then models, each filtered by the query. */
  static rows(input: {
    readonly agents: ReadonlyArray<AgentInfo>
    readonly models: ReadonlyArray<ModelInfo>
    readonly query: string
  }): ReadonlyArray<PickerRow> {
    const query = input.query.trim().toLowerCase()
    const matches = (row: PickerRow) => query === '' || row.label.toLowerCase().includes(query)
    const agents = input.agents.map((agent): PickerRow => ({
      key: `agent:${agent.id}`,
      kind: 'agent',
      label: agent.id,
      description: agent.model ?? 'Default model',
      agentId: agent.id,
      model: agent.model ?? '',
      available: true,
    }))
    const models = input.models.map((model): PickerRow => ({
      key: `model:${model.id}`,
      kind: 'model',
      label: model.id,
      description: model.available ? model.provider : `${model.provider} · no account`,
      agentId: '',
      model: model.id,
      available: model.available,
    }))
    return [...agents.filter(matches), ...models.filter(matches)]
  }

  /** The key the next arrow press lands on, wrapping through the available rows. */
  static nextKey(rows: ReadonlyArray<PickerRow>, active: string, delta: number): string {
    const available = rows.filter(row => row.available)
    if (available.length === 0) return ''
    const current = available.findIndex(row => row.key === active)
    const index = current === -1 ? (delta > 0 ? 0 : available.length - 1) : (current + delta + available.length) % available.length
    return available[index]?.key ?? ''
  }

  /** The choice a picked row means; a model row keeps the agent the thread already runs with. */
  static choiceOfRow(row: PickerRow, currentAgent: string): PickedChoice {
    return row.kind === 'agent' ? { agentId: row.agentId, model: row.model } : { agentId: currentAgent, model: row.model }
  }
}

export interface PickerViewOptions<Message> {
  readonly model: PickerState
  readonly selected: { readonly agentId: string; readonly model: string }
  readonly onQuery: (query: string) => Message
  readonly onMove: (key: string) => Message
  readonly onRun: (key: string) => Message
  readonly onClose: Message
}

const labelBase = { fontFamily: 'mono', fontSize: 'sm' } as const

const styles = {
  panel: css.class({
    position: 'absolute',
    top: '60px',
    right: '16px',
    display: 'flex',
    flexDirection: 'column',
    width: 'min(360px, calc(100vw - 32px))',
    maxHeight: 'min(480px, calc(100dvh - 88px))',
    padding: 0.75,
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    phone: { right: '8px', left: '8px', width: 'auto', maxHeight: '70dvh' },
  }),
  search: css.class({
    flex: 'none',
    boxSizing: 'border-box',
    height: '34px',
    paddingBlock: 0,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    outline: 'none',
    _focus: { borderColor: 'fg-subtle' },
    phone: { height: '40px' },
  }),
  list: css.class({ minHeight: 0, overflowY: 'auto', paddingTop: 0.25 }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1,
    width: '100%',
    minHeight: '34px',
    $raw: { padding: '5px 8px' },
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    '&[data-active="true"]': { backgroundColor: 'bg-active' },
    _disabled: { color: 'fg-subtle', cursor: 'default' },
    '& > svg': { color: 'accent' },
    phone: { minHeight: '44px' },
  }),
  text: css.class({ display: 'flex', flex: 1, flexDirection: 'column', minWidth: 0, gap: 'px' }),
  label: css.class(labelBase),
  selectedLabel: css.class(labelBase, { fontWeight: 'semibold' }),
  description: css.class({ color: 'fg-subtle', fontSize: '2xs' }),
}

const rowView = <Message>(
  row: PickerRow,
  active: string,
  selected: PickerViewOptions<Message>['selected'],
  onRun: (key: string) => Message,
  h: HtmlBuilder<Message>,
): Html => {
  const isSelected = row.kind === 'agent' ? row.agentId === selected.agentId : row.model === selected.model
  return h.button(
    [
      h.Class(styles.row),
      h.DataAttribute('value', row.key),
      h.DataAttribute('active', row.key === active ? 'true' : 'false'),
      h.DataAttribute('selected', isSelected ? 'true' : 'false'),
      h.Disabled(!row.available),
      h.OnClick(onRun(row.key)),
    ],
    [
      h.span(
        [h.Class(styles.text)],
        [
          h.span([h.Class(classes(isSelected ? styles.selectedLabel : styles.label, truncate))], [row.label]),
          h.span([h.Class(classes(styles.description, truncate))], [row.description]),
        ],
      ),
      ...(isSelected ? [icon('check', h, 'xs')] : []),
    ],
  )
}

/** The agent and model picker panel, anchored under the header chip. */
export const pickerView = <Message>(options: PickerViewOptions<Message>, h: HtmlBuilder<Message>): Html => {
  const model = options.model
  if (!model.open) return h.div([h.Hidden(true)], [])
  const rows = Picker.rows(model)
  const available = rows.filter(row => row.available)
  const active = available.some(row => row.key === model.active) ? model.active : (available[0]?.key ?? '')
  const move = (delta: number) => {
    const key = Picker.nextKey(rows, active, delta)
    return key === '' ? Option.none() : Option.some(options.onMove(key))
  }
  const group = (heading: string, kind: PickerRow['kind']) => {
    const listed = rows.filter(row => row.kind === kind)
    return listed.length === 0
      ? []
      : [
          h.p([h.Class(overlayStyles.heading)], [heading]),
          h.div(
            [h.Class(overlayStyles.group)],
            listed.map(row => rowView(row, active, options.selected, options.onRun, h)),
          ),
        ]
  }
  return h.div(
    [h.Id('model-picker-layer'), h.Class(overlayStyles.layer)],
    [
      h.div([h.Class(overlayStyles.backdrop), h.AriaHidden(true), h.OnClick(options.onClose)], []),
      h.div(
        [
          h.Id('model-picker'),
          h.Class(styles.panel),
          h.Role('dialog'),
          h.AriaLabel('Agent and model'),
          h.OnKeyDownPreventDefault(key => (key === 'Escape' ? Option.some(options.onClose) : Option.none())),
        ],
        [
          h.input([
            h.Id('picker-search'),
            h.Class(styles.search),
            h.Type('text'),
            h.AriaLabel('Search agents and models'),
            h.Placeholder('Search'),
            h.Value(model.query),
            h.OnInput(value => options.onQuery(value)),
            h.OnKeyDownPreventDefault(key => {
              if (key === 'ArrowDown') return move(1)
              if (key === 'ArrowUp') return move(-1)
              if (key === 'Enter') return active === '' ? Option.none() : Option.some(options.onRun(active))
              return Option.none()
            }),
          ]),
          h.div(
            [h.Id('picker-list'), h.Class(styles.list), h.Role('listbox'), h.AriaLabel('Agents and models')],
            [
              ...group('Agents', 'agent'),
              ...group('Models', 'model'),
              rows.length === 0
                ? h.p([h.Id('picker-empty'), h.Class(overlayStyles.empty)], [model.loading ? 'Loading…' : 'No agents or models match.'])
                : h.span([], []),
            ],
          ),
          model.error === '' ? h.p([h.Id('picker-error')], []) : h.p([h.Id('picker-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
        ],
      ),
    ],
  )
}
