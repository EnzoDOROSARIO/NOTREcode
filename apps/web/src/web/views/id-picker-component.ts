import { Command, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Combobox } from '@effect/ui-kit'
import type { SettingKind } from '@maocode/runtime-contracts/settings'
import { Effect, Option, Schema } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { KernelClient } from '../kernel-client.ts'
import type { SourceItem } from './setting-shape.ts'

/**
 * The picker a setting annotated `x-kind` draws, as a child of the settings form (`setting-controls.ts`): a model or an
 * account becomes a combobox over the ids the installation can call (`models.list`, `accounts.list`, as the Agents
 * panel's Models row offers them), so the field reads the chosen id and a word narrows the list. A `secret:ALIAS`
 * reference draws the secrets plugin's own control instead (`setting-controls.ts`); with that plugin off, a searchable
 * list of the aliases `secrets.list` knows. A value no list names yet still shows, so a hand-set id is never drawn as
 * empty.
 */

/** What a picker offers: one row per known id, headed by model providers where `headed` says so. */
export interface PickableIds {
  readonly items: ReadonlyArray<SourceItem>
  /** The heading a row sits under (`anthropic`), where a list has headings at all. */
  readonly headingOf?: ((id: string) => string) | undefined
  /** Whether the list is drawn in headed sections, a model under its provider. */
  readonly headed?: boolean | undefined
  /** What an empty field reads, and what the empty row sets: `No model`, `Any account`. */
  readonly emptyLabel: string
}

/** The ids every picker of one settings form picks from, read once as the form opens. */
const PickedIds = Schema.Struct({
  models: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  accounts: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  secrets: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
})
type PickedIds = typeof PickedIds.Type

/** What a field that has not read its ids yet picks from: nothing, so it shows its value and offers no wrong row. */
const emptyPicked: PickedIds = { models: [], accounts: [], secrets: [] }

/** `models.list` and `accounts.list` as far as the pickers read them, so an answer with more fields still fits. */
const ModelRow = Schema.Struct({ id: Schema.String, available: Schema.Boolean })
const AccountRow = Schema.Struct({
  account: Schema.Struct({ id: Schema.String, displayName: Schema.String, enabled: Schema.optionalKey(Schema.Boolean) }),
})

const modelRows = (answer: Schema.Json): ReadonlyArray<SourceItem> =>
  (Array.isArray(answer) ? answer : []).flatMap(row => {
    const read = Schema.decodeUnknownOption(ModelRow)(row)
    return read._tag === 'Some' && read.value.available ? [{ id: read.value.id, label: read.value.id }] : []
  })

const accountRows = (answer: Schema.Json): ReadonlyArray<SourceItem> =>
  (Array.isArray(answer) ? answer : []).flatMap(row => {
    const read = Schema.decodeUnknownOption(AccountRow)(row)
    return read._tag === 'Some' && read.value.account.enabled !== false ? [{ id: read.value.account.id, label: read.value.account.displayName }] : []
  })

/** A `secrets.list` row: one alias and where it is used. The value never leaves the server, so only the alias is read. */
const SecretUses = Schema.Array(Schema.Struct({ alias: Schema.String }))
const SecretRows = Schema.Struct({ uses: SecretUses })

const secretRows = (answer: Schema.Json): ReadonlyArray<SourceItem> => {
  const read = Schema.decodeUnknownOption(SecretRows)(answer)
  return Option.match(read, {
    onNone: () => [],
    onSome: report => report.uses.map(use => ({ id: use.alias, label: use.alias })),
  })
}

const noItems = (): ReadonlyArray<SourceItem> => []

/** One row per id, the first reading winning (a model a provider lists twice is one row). */
const distinct = (items: ReadonlyArray<SourceItem>): ReadonlyArray<SourceItem> => {
  const seen = new Set<string>()
  return items.filter(item => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

/** A model's provider: the id's own first segment, whatever the id reads. */
const providerOf = (id: string) => id.slice(0, Math.max(0, id.indexOf('/')))

/** The rows one kind picks from, from the read the field made. */
const idsFor = (kind: SettingKind, picked: PickedIds): PickableIds => {
  switch (kind) {
    case 'model':
      return { items: picked.models, headingOf: providerOf, headed: true, emptyLabel: 'No model' }
    case 'account':
      return { items: picked.accounts, emptyLabel: 'Any account' }
    case 'secret':
      // The secrets plugin's own control draws a reference; with it off, its aliases are the picker's rows.
      return { items: picked.secrets, emptyLabel: 'No secret' }
  }
}

/** A name a person reads for a model: its id past the provider (`gpt-5-mini`); the full id stays its tooltip. */
const shortName = (id: string) => (id.includes('/') ? id.slice(id.indexOf('/') + 1) : id)

const styles = {
  // The combobox reads as the form's own text field: same height, border and type, so a model row and a word row sit alike.
  trigger: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    minHeight: '32px',
    paddingBlock: 0,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'start',
    cursor: 'pointer',
    '&[aria-invalid="true"]': { borderColor: 'danger' },
    '&[data-popup-open]': { borderColor: 'accent' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    phone: { minHeight: '44px', fontSize: 'base' },
  }),
  value: css.class({ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  empty: css.class({ color: 'fg-subtle' }),
  chevron: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs' }),
  positioner: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible', outline: 'none' }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    boxSizing: 'border-box',
    width: 'max(280px, var(--anchor-width, 280px))',
    maxWidth: 'min(420px, calc(100vw - 16px))',
    maxHeight: 'min(360px, var(--available-height, 360px))',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  search: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    _focusVisible: { borderColor: 'accent' },
    phone: { minHeight: '44px', fontSize: 'base' },
  }),
  heading: css.class({ paddingInline: 1.25, paddingBlock: 0.5, color: 'fg-subtle', fontSize: 'xs', fontWeight: 'medium' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minHeight: 0, overflowY: 'auto' }),
  entry: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1.25,
    borderRadius: 'md',
    color: 'fg',
    fontSize: 'sm',
    cursor: 'pointer',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    '&[data-selected]': { color: 'fg' },
    phone: { minHeight: '44px' },
  }),
  entryLabel: css.class({ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  entryNote: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs' }),
  check: css.class({ flex: 'none', color: 'accent' }),
  none: css.class({ paddingInline: 1.25, paddingBlock: 1, color: 'fg-subtle', fontSize: 'sm' }),
}

const IdPickerMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  Picked: { value: Schema.String },
  RequestedInputValue: { value: Schema.String },
  Highlighted: {},
  Settled: {},
  /** A model or an account picker's ids arrived (the form read them once, with `LoadPickedIds`). */
  PickedIds: { picked: PickedIds },
})
type IdPickerMessage = typeof IdPickerMessage.Type

/** A pick is the setting's own write: the id, or `null` for the empty row (back to the plugin's default). */
const IdPickerEvents = UiSchema.TaggedEnum({ Chosen: { value: Schema.NullOr(Schema.String) } })
type IdPickerEvents = typeof IdPickerEvents.Type

const IdPickerProps = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** The field's value, `''` for none: a JSON text that names no id. */
  value: Schema.String,
  invalid: Schema.Boolean,
  kind: Schema.Literals(['model', 'account', 'secret']),
  /** Whether the empty row is offered: only where the setting may be unset. */
  clearable: Schema.Boolean,
})

const IdPickerDef = Html.component({
  name: 'IdPicker',
  props: IdPickerProps,
  model: Schema.Struct({ open: Schema.Boolean, query: Schema.String, picked: Schema.NullOr(PickedIds) }),
  message: IdPickerMessage,
  events: IdPickerEvents,
})

/**
 * What the list draws now: the combobox's filtered items, grouped in the order the form's headings name them (a model
 * under its provider), a value with no heading first, and a heading dropped once its last row is filtered out.
 */
const visibleGroups = (options: {
  readonly items: ReadonlyArray<{ readonly value: string }>
  readonly headings: ReadonlyArray<string>
  readonly headingOf: (value: string) => string
}): ReadonlyArray<{ readonly title: string; readonly values: ReadonlyArray<string> }> => {
  const groups = new Map<string, Array<string>>()
  for (const item of options.items) {
    const title = options.headingOf(item.value)
    const rows = groups.get(title)
    if (rows === undefined) groups.set(title, [item.value])
    else rows.push(item.value)
  }
  const order = [...new Set(['', ...options.headings, ...[...groups.keys()].filter(title => !options.headings.includes(title))])]
  return order.flatMap(title => {
    const values = groups.get(title) ?? []
    return values.length === 0 ? [] : [{ title, values }]
  })
}

/** An option a picker offers: the value it sets, and the name a person reads for it. */
export interface PickerOption {
  readonly value: string
  readonly label: string
}

/**
 * The options one setting's picker offers: the ids the form read, a value no list names yet kept as its own row (a
 * hand-set id is shown, never dropped), the empty row first where the setting may be unset, and the groups for drawing.
 */
const pickerOptions = (options: { readonly ids: PickableIds; readonly value: string; readonly clearable: boolean }): ReadonlyArray<PickerOption> => {
  const rows = options.ids.items.map(item => ({ value: item.id, label: item.label === item.id ? shortName(item.id) : item.label }))
  const known = options.value === '' || rows.some(row => row.value === options.value)
  return [
    ...(options.clearable ? [{ value: '', label: options.ids.emptyLabel }] : []),
    ...(known ? [] : [{ value: options.value, label: shortName(options.value) }]),
    ...rows,
  ]
}

/** The headings a picker draws, in the order the ids give them (`anthropic`, then `openai`); none for a flat list. */
const pickerHeadings = (ids: PickableIds): ReadonlyArray<string> =>
  ids.headed === true ? [...new Set(ids.items.map(item => ids.headingOf?.(item.id) ?? ''))].filter(title => title !== '') : []

/** The heading a value sits under: its own when the list heads its rows, none for the empty row. */
const headingFor = (ids: PickableIds) => (value: string) => (value === '' || ids.headed !== true ? '' : (ids.headingOf?.(value) ?? ''))

/** The combobox's parts, as its own `view` callback hands them (the kit exports no type for them). */
type ComboboxParts = Parameters<Parameters<typeof Combobox>[1]['view']>[0]

/** The rows of one group, the chosen one marked, keyed so React and the DOM agree across a narrowing. */
const groupRows = (
  h: Html.H<IdPickerMessage>,
  combobox: ComboboxParts,
  values: ReadonlyArray<string>,
  shown: ReadonlyArray<PickerOption>,
  props: typeof IdPickerProps.Type,
  chosen: string,
) =>
  values.flatMap(value => {
    const item = shown.find(option => option.value === value)
    return item === undefined
      ? []
      : [
          h.div.key(value).children(
            combobox
              .item({ element: h.div, value })
              .class(styles.entry)
              .attr('data-id-picker-option', `${props.id}|${value}`)
              .attr('data-tip', value)
              .children(
                h.span.class(styles.entryLabel).children(item.label),
                value === chosen ? h.span.class(styles.check).attr('aria-hidden', 'true').children('✓') : h.span.class(styles.entryNote),
              ),
          ),
        ]
  })

/**
 * Reads the ids a field picks from, as its picker opens: the models an account can call (`models.list`), the accounts
 * (`accounts.list`) and the aliases a secret reference may name (`secrets.list`, for the field the secrets plugin does
 * not draw itself). A read whose plugin is off fails into an empty list, and the field then stays free text.
 */
export class LoadPickedIds extends Command.Service<LoadPickedIds>()('id-picker/LoadPickedIds', { args: {}, success: IdPickerMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      // Each read names its operation literally, so the exposure-groups guard sees which page call needs which group.
      const read = (kind: SettingKind) => {
        switch (kind) {
          case 'model':
            return client.invokeById('models.list', {}).pipe(Effect.map(modelRows), Effect.orElseSucceed(noItems))
          case 'account':
            return client.invokeById('accounts.list', {}).pipe(Effect.map(accountRows), Effect.orElseSucceed(noItems))
          case 'secret':
            return client.invokeById('secrets.list', {}).pipe(Effect.map(secretRows), Effect.orElseSucceed(noItems))
        }
      }
      return () =>
        Effect.all([read('model'), read('account'), read('secret')], { concurrency: 'unbounded' }).pipe(
          // One row per id, the first reading winning (a model a provider lists twice is one row).
          Effect.map(([modelItems, accountItems, secretItems]) =>
            IdPickerMessage.PickedIds({
              picked: { models: [...distinct(modelItems)], accounts: [...distinct(accountItems)], secrets: [...distinct(secretItems)] },
            }),
          ),
        )
    }),
  )
}

/**
 * Raycast's and Linear's setting dropdown with a search (the Agents panel picks its model the same way): the field
 * reads the chosen id, opens a list above it grouped by provider, and typing a word narrows it. Esc closes without a
 * pick. The empty row reads `No model` or `Any account` and takes the value back out.
 */
export const IdPicker = IdPickerDef.make({
  init: $ => $.set({ open: false, query: '', picked: null }).run(LoadPickedIds.make({})),
  update: {
    RequestedOpen: $ => $.evolve({ open: true }),
    RequestedClose: $ => $.evolve({ open: false }),
    RequestedInputValue: ($, { value }) => $.evolve({ query: value }),
    Highlighted: $ => $,
    Settled: $ => $.evolve({ open: false }),
    Picked: ($, { value }) => $.evolve({ open: false, query: '' }).emit(IdPickerEvents.Chosen({ value: value === '' ? null : value })),
    PickedIds: ($, { picked }) => $.evolve({ picked: { models: [...picked.models], accounts: [...picked.accounts], secrets: [...picked.secrets] } }),
  },
  // The combobox's own `view` reads the props and the picked value; the field around it only needs the three that draw.
  view: (h, model) => {
    const props = h.props
    // The ids the form lists, read as this field opens (a secret's aliases come from the secrets plugin's own control).
    const ids = idsFor(props.kind, model.picked ?? emptyPicked)
    const shown = pickerOptions({ ids, value: props.value, clearable: props.clearable })
    const chosen = shown.find(item => item.value === props.value && item.value !== '')
    return h.span.children(
      Combobox(h, {
        key: 'id-picker',
        props: { open: model.open, value: chosen?.value ?? null, inputValue: model.query, items: [...shown], id: props.id, inputInPopup: true },
        onEmit: {
          RequestedOpen: () => IdPickerMessage.RequestedOpen(),
          RequestedClose: () => IdPickerMessage.RequestedClose(),
          Picked: ({ value }) => IdPickerMessage.Picked({ value: typeof value === 'string' ? value : '' }),
          RequestedInputValue: ({ inputValue }) => IdPickerMessage.RequestedInputValue({ value: inputValue }),
          Highlighted: () => IdPickerMessage.Highlighted(),
          Settled: () => IdPickerMessage.Settled(),
        },
        view: combobox => {
          // The combobox's own filter, grouped as the field draws it: a heading leaves once its last row is filtered out.
          const groups = visibleGroups({ items: combobox.items, headings: pickerHeadings(ids), headingOf: headingFor(ids) })
          return h.span.children(
            combobox
              .trigger(h.button)
              .attr('type', 'button')
              .attr('aria-label', props.label)
              .attr('aria-invalid', String(props.invalid))
              .attr('data-id-picker', `${props.id}|${props.kind}`)
              .class(styles.trigger)
              .children(
                combobox.value(h.span).class(chosen === undefined ? classes(styles.value, styles.empty) : styles.value),
                h.span.class(styles.chevron).attr('aria-hidden', 'true').children('▾'),
              ),
            combobox.positioner(h.div.class(styles.positioner)).children(
              combobox
                .popup(h.div.class(styles.popup))
                .attr('data-id-picker-list', props.id)
                .children(
                  combobox
                    .input(h.input)
                    .attr('id', `${props.id}-search`)
                    .attr('aria-label', `Search ${props.kind === 'model' ? 'models' : props.kind === 'account' ? 'accounts' : 'secrets'}`)
                    .attr('placeholder', props.kind === 'model' ? 'Search models…' : props.kind === 'account' ? 'Search accounts…' : 'Search secrets…')
                    .attr('autocomplete', 'off')
                    .attr('spellcheck', 'false')
                    .class(styles.search),
                  combobox.list(h.div.class(styles.list)).children(
                    ...groups.map(group =>
                      h.div
                        .key(`group:${group.title}`)
                        .children(
                          group.title === ''
                            ? []
                            : h.div.class(styles.heading).attr('aria-hidden', 'true').attr('data-id-picker-group', group.title).children(group.title),
                          ...groupRows(h, combobox, group.values, shown, props, chosen?.value ?? ''),
                        ),
                    ),
                    h.div.key('$none').children(
                      combobox
                        .empty(h.div.class(styles.none))
                        .attr('data-id-picker-none', props.id)
                        .children(ids.items.length === 0 ? 'Nothing to pick from yet.' : 'No match.'),
                    ),
                  ),
                ),
            ),
          )
        },
      }),
    )
  },
})
