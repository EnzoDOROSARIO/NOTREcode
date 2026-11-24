import { AgentInfo } from '@maocode/agent-loop/contracts'
import { ModelInfo } from '@maocode/models/contracts'
import { Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { icon } from '../icons.ts'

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
      h.Class('picker-row'),
      h.DataAttribute('value', row.key),
      h.DataAttribute('active', row.key === active ? 'true' : 'false'),
      h.DataAttribute('selected', isSelected ? 'true' : 'false'),
      h.Disabled(!row.available),
      h.OnClick(onRun(row.key)),
    ],
    [
      h.span(
        [h.Class('picker-row-text')],
        [h.span([h.Class('picker-row-label')], [row.label]), h.span([h.Class('picker-row-description')], [row.description])],
      ),
      ...(isSelected ? [icon('check', h)] : []),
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
          h.p([h.Class('picker-heading')], [heading]),
          h.div(
            [h.Class('picker-group')],
            listed.map(row => rowView(row, active, options.selected, options.onRun, h)),
          ),
        ]
  }
  return h.div(
    [h.Id('model-picker-layer'), h.Class('overlay picker-layer')],
    [
      h.div([h.Class('overlay-backdrop'), h.AriaHidden(true), h.OnClick(options.onClose)], []),
      h.div(
        [
          h.Id('model-picker'),
          h.Class('picker'),
          h.Role('dialog'),
          h.AriaLabel('Agent and model'),
          h.OnKeyDownPreventDefault(key => (key === 'Escape' ? Option.some(options.onClose) : Option.none())),
        ],
        [
          h.input([
            h.Id('picker-search'),
            h.Class('picker-search'),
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
            [h.Id('picker-list'), h.Class('picker-list'), h.Role('listbox'), h.AriaLabel('Agents and models')],
            [
              ...group('Agents', 'agent'),
              ...group('Models', 'model'),
              rows.length === 0
                ? h.p([h.Id('picker-empty'), h.Class('picker-empty')], [model.loading ? 'Loading…' : 'No agents or models match.'])
                : h.span([], []),
            ],
          ),
          model.error === '' ? h.p([h.Id('picker-error')], []) : h.p([h.Id('picker-error'), h.Class('inline-error'), h.Role('alert')], [model.error]),
        ],
      ),
    ],
  )
}
