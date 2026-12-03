import { Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Schema, Stream } from 'effect'
import { classes, inlineError, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '../icons.ts'
import { adoptDrawn } from './echoes.ts'
import { overlayStyles } from './overlay-styles.ts'
import { Picker, type PickerRow } from './picker.ts'
import { PickerFacts, pickerChannel } from './picker-facts.ts'

/**
 * The agent, model and effort picker as an Effect UI component (`plans/work/effect-ui-phase4.md`, 3b.5), opening above
 * the composer card from its model chip (DSH's model seat beside Send). The shell keeps the picker's state, because the chip, the page's `picker.*` commands and the ui-control
 * snapshot read it, and publishes it on the page's picker channel (`picker-facts.ts`); the panel draws it, focuses its
 * search as it mounts, and reports the query, the keys and the pick.
 */

export const PickerMessage = UiSchema.TaggedEnum({
  Received: { facts: PickerFacts },
  Typed: { value: Schema.String },
  PressedKey: { key: Schema.String },
  Picked: { key: Schema.String },
  PickedEffort: { effort: Schema.String },
  Dismissed: {},
  Focused: {},
})

/** What the panel asks the shell to do: the same messages its Foldkit panel sent. */
export const PickerEvents = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  Moved: { key: Schema.String },
  Ran: { key: Schema.String },
  Effort: { effort: Schema.String },
  Closed: {},
})

const PickerModel = Schema.Struct({ facts: PickerFacts, query: Schema.String, queryEchoes: Schema.Array(Schema.String) })
type PickerModel = typeof PickerModel.Type

const labelBase = { fontFamily: 'mono', fontSize: 'sm' } as const

const styles = {
  // The layer is the page; the panel sits on the composer card (its positioned ancestor), right-aligned above it. A phone
  // dims the page behind it: there the panel is a sheet, and a tap on the dimmed page closes it.
  layer: css.class({ position: 'fixed', inset: 0, zIndex: 40, phone: { backgroundColor: 'scrim' } }),
  panel: css.class({
    position: 'absolute',
    right: '8px',
    bottom: 'calc(100% + 8px)',
    zIndex: 41,
    display: 'flex',
    flexDirection: 'column',
    width: 'min(360px, calc(100vw - 32px))',
    maxHeight: 'min(480px, calc(100dvh - 160px))',
    padding: 0.75,
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    // A phone's picker is a bottom sheet (DSH): the whole width, on the bottom edge where the thumb is, over the home bar.
    phone: {
      position: 'fixed',
      right: 0,
      left: 0,
      bottom: 0,
      width: 'auto',
      maxHeight: '85dvh',
      paddingInline: 1.5,
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      borderTopLeftRadius: 'xl',
      borderTopRightRadius: 'xl',
      $raw: { paddingBottom: 'max(12px, env(safe-area-inset-bottom))' },
    },
  }),
  // The sheet's head: its name and a Close a thumb reaches, since a phone has no Escape key. A desktop popover has neither.
  head: css.class({ display: 'none', phone: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, paddingBottom: 0.5 } }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold', color: 'fg' }),
  close: css.class({
    minWidth: '44px',
    minHeight: '44px',
    border: 0,
    borderRadius: 'full',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  }),
  efforts: css.class({ display: 'flex', gap: 0.5, paddingTop: 0.5, paddingInline: 0.5 }),
  effort: css.class({
    flex: 1,
    minHeight: '30px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-checked="true"]': { borderColor: 'fg-subtle', backgroundColor: 'bg-active', color: 'fg' },
    phone: { minHeight: '44px' },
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
    _focus: { borderColor: 'accent' },
    phone: { height: '44px' },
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
    phone: { minHeight: '44px' },
  }),
  text: css.class({ display: 'flex', flex: 1, flexDirection: 'column', minWidth: 0, gap: 'px' }),
  label: css.class(labelBase),
  selectedLabel: css.class(labelBase, { fontWeight: 'semibold' }),
  description: css.class({ color: 'fg-subtle', fontSize: '2xs' }),
  check: css.class({ color: 'accent' }),
}

/** The efforts `agent.run` accepts, and the provider's own default (`''` sends none). */
const efforts = [
  { value: '', label: 'Default', title: 'The provider decides how long the model thinks' },
  { value: 'low', label: 'Low', title: 'Cheapest and fastest' },
  { value: 'medium', label: 'Medium', title: 'Balanced' },
  { value: 'high', label: 'High', title: 'Spends the most output tokens and time on reasoning' },
] as const

/**
 * The search field: it takes the focus as the panel appears, from whichever control opened it. A touch screen leaves it
 * alone: its keyboard would rise over the sheet's rows before the person chose to search them.
 */
const PickerSearch = Html.ref('PickerSearch', 'input')

const touchScreen = (): boolean => globalThis.matchMedia?.('(hover: none)').matches ?? false

/** The rows on screen and the one the keys stand on: the highlighted row if it is still available, else the first. */
const listed = (model: PickerModel) => {
  const rows = Picker.rows({ agents: model.facts.picker.agents, models: model.facts.picker.models, query: model.query })
  const available = rows.filter(row => row.available)
  const active = available.some(row => row.key === model.facts.picker.active) ? model.facts.picker.active : (available[0]?.key ?? '')
  return { rows, active }
}

const PickerDef = Html.component({ name: 'Picker', model: PickerModel, message: PickerMessage, events: PickerEvents })

export const PickerPanel = PickerDef.make({
  init: $ => {
    const facts = pickerChannel.current()
    const opened = $.set({ facts, query: facts.picker.query, queryEchoes: [] })
    return touchScreen() ? opened : opened.run(HtmlCommand.focus(PickerSearch, () => PickerMessage.Focused()))
  },
  subscriptions: () => [Subscription.make('facts', pickerChannel.changes.pipe(Stream.map(facts => PickerMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => {
      const query = adoptDrawn({ drawn: facts.picker.query, field: $.model.query, echoes: $.model.queryEchoes })
      return $.set({ facts, query: query.field, queryEchoes: query.echoes })
    },
    Typed: ($, { value }) => $.evolve({ query: value, queryEchoes: [...$.model.queryEchoes, value] }).emit(PickerEvents.Typed({ value })),
    PressedKey: ($, { key }) => {
      if (key === 'Escape') return $.emit(PickerEvents.Closed())
      const { rows, active } = listed($.model)
      if (key === 'Enter') return active === '' ? $ : $.emit(PickerEvents.Ran({ key: active }))
      const next = Picker.nextKey(rows, active, key === 'ArrowDown' ? 1 : -1)
      return next === '' ? $ : $.emit(PickerEvents.Moved({ key: next }))
    },
    Picked: ($, { key }) => $.emit(PickerEvents.Ran({ key })),
    PickedEffort: ($, { effort }) => $.emit(PickerEvents.Effort({ effort })),
    Dismissed: $ => $.emit(PickerEvents.Closed()),
    Focused: $ => $,
  },
  view: (h, model) => {
    const picker = model.facts.picker
    const { rows, active } = listed(model)
    const rowView = (row: PickerRow) => {
      const isSelected = row.kind === 'agent' ? row.agentId === model.facts.selectedAgent : row.model === model.facts.selectedModel
      return h.button
        .key(row.key)
        .attr('type', 'button')
        .class(styles.row)
        .attr('data-value', row.key)
        .attr('data-active', row.key === active ? 'true' : 'false')
        .attr('data-selected', isSelected ? 'true' : 'false')
        .disabled(!row.available)
        .on('click', PickerMessage.Picked({ key: row.key }))
        .children(
          h.span
            .class(styles.text)
            .children(
              h.span.class(classes(isSelected ? styles.selectedLabel : styles.label, truncate)).children(row.label),
              h.span.class(classes(styles.description, truncate)).children(row.description),
            ),
          ...(isSelected ? [h.span.class(classes(iconMasks.check, styles.check)).attr('aria-hidden', 'true')] : []),
        )
    }
    const group = (heading: string, kind: PickerRow['kind']) => {
      const rowsOfKind = rows.filter(row => row.kind === kind)
      return rowsOfKind.length === 0
        ? []
        : [
            h.p.key(`${kind}:heading`).class(overlayStyles.heading).children(heading),
            h.div
              .key(kind)
              .class(overlayStyles.group)
              .children(...rowsOfKind.map(rowView)),
          ]
    }
    const effortRow = h.div
      .attr('id', 'picker-efforts')
      .class(styles.efforts)
      .attr('role', 'radiogroup')
      .attr('aria-label', 'Reasoning effort')
      .children(
        ...efforts.map(effort =>
          h.button
            .key(effort.value === '' ? 'default' : effort.value)
            .attr('type', 'button')
            .attr('role', 'radio')
            .attr('data-effort', effort.value === '' ? 'default' : effort.value)
            .attr('aria-checked', model.facts.selectedEffort === effort.value ? 'true' : 'false')
            .attr('title', effort.title)
            .class(styles.effort)
            .on('click', PickerMessage.PickedEffort({ effort: effort.value }))
            .children(effort.label),
        ),
      )
    return h.div.attr('id', 'model-picker-layer').children(
      h.div.class(styles.layer).attr('aria-hidden', 'true').on('click', PickerMessage.Dismissed()),
      h.div
        .attr('id', 'model-picker')
        .class(styles.panel)
        .attr('role', 'dialog')
        .attr('aria-label', 'Agent and model')
        .on('keydown', ({ key }) => (key === 'Escape' ? PickerMessage.PressedKey({ key }) : undefined), { preventDefault: true })
        .children(
          h.div
            .class(styles.head)
            .children(
              h.h2.class(styles.title).children('Agent and model'),
              h.button
                .attr('type', 'button')
                .attr('id', 'picker-close')
                .class(styles.close)
                .attr('aria-label', 'Close')
                .on('click', PickerMessage.Dismissed())
                .children('×'),
            ),
          h.input
            .attr('id', 'picker-search')
            .class(styles.search)
            .attr('type', 'text')
            .attr('aria-label', 'Search agents and models')
            .attr('placeholder', 'Search')
            .value(model.query)
            .on('input', ({ value }) => PickerMessage.Typed({ value }))
            .on('keydown', ({ key }) => (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' ? PickerMessage.PressedKey({ key }) : undefined), {
              preventDefault: true,
            })
            .ref(PickerSearch),
          h.p.class(overlayStyles.heading).children('Effort'),
          effortRow,
          h.div
            .attr('id', 'picker-list')
            .class(styles.list)
            .attr('role', 'listbox')
            .attr('aria-label', 'Agents and models')
            .children(
              ...group('Agents', 'agent'),
              ...group('Models', 'model'),
              ...(rows.length === 0
                ? [
                    h.p
                      .attr('id', 'picker-empty')
                      .class(overlayStyles.empty)
                      .children(picker.loading ? 'Loading…' : 'No agents or models match.'),
                  ]
                : []),
            ),
          picker.error === '' ? h.p.attr('id', 'picker-error') : h.p.attr('id', 'picker-error').class(inlineError).attr('role', 'alert').children(picker.error),
        ),
    )
  },
})
