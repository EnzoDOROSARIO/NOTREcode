import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { secretReferenceFormat } from '@maocode/runtime-contracts/secret-reference'
import type { SettingKind, SettingRequirement, SettingSource } from '@maocode/runtime-contracts/settings'
import { gripGlyph } from '@maocode/web-plugin/grip'
import { settingControlSlot } from '@maocode/runtime-contracts/ui'
import { pageSlots } from '@maocode/web-plugin/page-sources'
import { PanelParts } from '@maocode/web-plugin/panel'
import { slotItems } from '@maocode/web-plugin/slot-items'
import { SelectField } from '@maocode/web-plugin/select-field'
import { Option, type Schema } from 'effect'
import { SettingsGroups } from '../settings-groups.ts'
import { fieldId, styles } from './setting-styles.ts'
import { type Shape, type SourceItem, SettingShape } from './setting-shape.ts'
import { IdPicker } from './id-picker-component.ts'

const { defaultFor, display, getIn, isWide, listEntries, parseText, recordEntries, removeAt, setIn, variantIndex } = SettingShape

/**
 * One control per setting value, drawn from its Schema's shape (`setting-shape.ts`), for an Effect UI island: a switch
 * for a boolean, a select for literals and for a union of kinds, a number field with its bounds, a text or `secret:`
 * reference field, a list editor, a record editor, a group of fields for a struct, an on/off switch in front of a value
 * that may be `null`, and JSON only for a shape none of these draws. The same controls and ids as the Foldkit
 * `setting-fields.ts`, so a setting looks and behaves the same in either form.
 */

/** What a control reports: text typed in a field, the value a switch, select, Add or Remove sent, or a field taken back out. */
export interface FieldEvents<Msg> {
  readonly edited: (path: ReadonlyArray<string>, text: string) => Msg
  readonly committed: (path: ReadonlyArray<string>, text: string) => Msg
  readonly set: (path: ReadonlyArray<string>, value: Schema.Json) => Msg
  readonly unset: (path: ReadonlyArray<string>) => Msg
}

interface FieldContext<Msg> {
  readonly key: string
  /** The whole value the form shows: the last edit until it is read back, else the effective value. */
  readonly root: Schema.Json
  /** A number's unit (`px`), drawn inside its field's end and read with the field. */
  readonly unit?: string | undefined
  readonly invalid: boolean
  readonly h: Html.H<Msg>
  readonly idOf: (path: ReadonlyArray<string>) => string
  readonly draftOf: (path: ReadonlyArray<string>) => string | undefined
  /** What an empty text field shows: the value the field takes when left empty (the palette's operation forms). */
  readonly placeholderOf?: ((path: ReadonlyArray<string>) => string | undefined) | undefined
  /** The known ids a declared source listed; `undefined` while unread or when it failed, and the list stays free text. */
  readonly sourceOf?: ((source: SettingSource) => ReadonlyArray<SourceItem> | undefined) | undefined
  /** What an optional choice's way back to its default reads (`Auto`); it then sits in the row as one more choice. */
  readonly unsetLabel?: string | undefined
  /** The layer a value at `path` comes from (`Project`), when the read says; an override names it on its line. */
  readonly layerOf?: ((path: ReadonlyArray<string>) => string | undefined) | undefined
  readonly events: FieldEvents<Msg>
}

// `any` requirements: a contributed control is a plugin's lazy child, whose services the page provides.
type Control<Msg> = View.ElementBuilder<Msg, any, any, any>

const switchView = <Msg>(context: FieldContext<Msg>, path: ReadonlyArray<string>, checked: boolean, label: string, text: string): Control<Msg> => {
  const h = context.h
  return h.button
    .attr('type', 'button')
    .attr('role', 'switch')
    .attr('id', context.idOf(path))
    .class(styles.switchTarget)
    .attr('aria-checked', String(checked))
    .attr('aria-label', label)
    .attr('data-setting-switch', context.key)
    .on('click', () => context.events.set(path, !checked))
    .children(h.span.class(styles.track).attr('aria-hidden', 'true'), text)
}

/** The bounds a number field states under it: `1–3`, `≥ 1`, `≤ 3`, or nothing when it has none. */
const boundsText = (shape: Extract<Shape, { readonly kind: 'number' }>) => {
  if (shape.minimum !== undefined && shape.maximum !== undefined) return `${shape.minimum}–${shape.maximum}`
  if (shape.minimum !== undefined) return `≥ ${shape.minimum}`
  if (shape.maximum !== undefined) return `≤ ${shape.maximum}`
  return ''
}

/**
 * A setting's description with its `code` drawn as code (VS Code's settings editor renders the same Markdown): a
 * description names values and keys, and a backtick is markup a person should never read.
 */
export const descriptionNodes = <Msg>(h: Html.H<Msg>, text: string) =>
  text
    .split(/(`[^`]+`)/u)
    .filter(piece => piece !== '')
    .map(piece => (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`') ? h.code.class(styles.code).children(piece.slice(1, -1)) : piece))

/** An optional value's way back to its default, offered first: picking it takes the value out, so the plugin or the Schema decides again. */
const unsetOption = { value: '', label: 'Default' }

/** What a closed JSON disclosure says about its value: whether it is set, and how much it holds. */
const jsonState = (value: Schema.Json): string => {
  if (value === null) return 'Not set'
  if (Array.isArray(value)) return value.length === 0 ? 'Empty' : `${value.length} ${value.length === 1 ? 'entry' : 'entries'}`
  if (typeof value !== 'object') return 'Set'
  const size = Object.keys(value).length
  return size === 0 ? 'Empty' : `${size} ${size === 1 ? 'field' : 'fields'}`
}

const segmentedLimit = { choices: 4, characters: 20 }

/** A literal as a person reads it: its annotation's title, else the value in words (`full-access` → Full access). */
const optionLabel = (shape: Extract<Shape, { readonly kind: 'enum' }>, option: Schema.Json) =>
  shape.titles?.[display(option)] ?? (typeof option === 'string' ? SettingsGroups.labelOf(option) : display(option))

/** The attributes every text-like field carries: its id, its label, its refusal, its text, and the two events of an edit. */
const textField = <Msg>(context: FieldContext<Msg>, path: ReadonlyArray<string>, value: string, label: string) => {
  const h = context.h
  return h.input
    .attr('id', context.idOf(path))
    .attr('aria-label', label)
    .attr('aria-invalid', String(context.invalid))
    .attr('placeholder', context.placeholderOf?.(path))
    .value(context.draftOf(path) ?? value)
    .on('input', ({ value: text }) => context.events.edited(path, text))
    .on('change', ({ value: text }) => context.events.committed(path, text))
}

/**
 * `fallback`: the value the plugin uses while a nested field is unset (its Schema's `default`), drawn as the empty
 * field's placeholder the way VS Code's settings editor shows a default, so an unset field never reads as nothing.
 */
const control = <Msg>(
  context: FieldContext<Msg>,
  shape: Shape,
  path: ReadonlyArray<string>,
  label: string,
  optional = false,
  fallback?: Schema.Json,
): Control<Msg> => {
  const h = context.h
  const value = getIn(context.root, path)
  switch (shape.kind) {
    case 'boolean':
      return switchView(context, path, value === true, label, value === true ? 'On' : 'Off')
    case 'enum': {
      const shown = display(value)
      const chosen = shape.options.some(option => display(option) === shown) ? shown : ''
      const unset = context.unsetLabel === undefined ? unsetOption : { ...unsetOption, label: context.unsetLabel }
      const choices = [...(optional ? [unset] : []), ...shape.options.map(option => ({ value: display(option), label: optionLabel(shape, option) }))]
      const limit = segmentedLimit.choices + (context.unsetLabel === undefined ? 0 : 1)
      const pick = (picked: string) => (picked === '' ? context.events.unset(path) : context.events.committed(path, picked))
      // Linear's and Raycast's settings: a few short choices are all on show as one segmented control; more, or longer
      // ones that would wrap in a group's column or on a phone, open a select.
      if (choices.length <= limit && choices.reduce((sum, choice) => sum + choice.label.length, 0) <= segmentedLimit.characters)
        return h.div
          .attr('id', context.idOf(path))
          .attr('data-setting-choice', context.key)
          .children(PanelParts.segmented(h, { label, value: chosen, options: choices, onPick: pick, marker: 'data-setting-option' }))
      return h.div.class(styles.select).children(
        SelectField(h, {
          key: context.idOf(path),
          props: { id: context.idOf(path), label, value: chosen, placeholder: unset.label, wide: true, options: choices },
          onEmit: event => pick(event.value),
        }),
      )
    }
    case 'number': {
      const range = boundsText(shape)
      const unitId = `${context.idOf(path)}-unit`
      const unit = shape.unit ?? context.unit
      const field = textField(context, path, value === null ? '' : display(value), label)
        .attr('type', 'number')
        .attr('placeholder', fallback === undefined || value !== null ? undefined : display(fallback))
        .class(unit === undefined ? styles.number : styles.numberWithUnit)
        .attr('inputmode', shape.integer ? 'numeric' : 'decimal')
        .attr('min', shape.minimum === undefined ? undefined : String(shape.minimum))
        .attr('max', shape.maximum === undefined ? undefined : String(shape.maximum))
        .attr('step', shape.integer ? '1' : 'any')
        .attr('aria-describedby', unit === undefined ? undefined : unitId)
      return h.div.class(styles.numberRow).children(
        // DSH's UnitInput: the unit a muted suffix inside the field, which a screen reader hears with it.
        unit === undefined
          ? field
          : h.span.class(styles.unitBox).children(field, h.span.attr('id', unitId).class(styles.unit).attr('data-setting-unit', context.key).children(unit)),
        range === '' ? [] : h.span.class(styles.hint).attr('data-setting-bounds', context.key).children(range),
      )
    }
    case 'string':
      // A text that names a model, an account or a secret draws that thing's picker (golden rule 16: the Schema says so,
      // `x-kind`), never a box that takes a typo as an id. A secret draws the secrets plugin's control first.
      if (shape.names !== undefined)
        return pickerView({
          h: context.h,
          key: context.key,
          path,
          label,
          kind: shape.names,
          requires: shape.requires,
          value,
          invalid: context.invalid,
          optional,
          idOf: context.idOf,
          events: context.events,
        })
      if (shape.secret && pageSlots.ordered(settingControlSlot(secretReferenceFormat), {}).length > 0) return contributedControl(context, path, label, value)
      // A `secret:ALIAS` reference draws the secrets plugin's SettingControl; with that plugin off, its aliases are the
      // picker's rows (`secrets.list`), and the field stays a plain `secret:` box until they are read.
      if (shape.secret) return secretField(context, path, label, value)
      return textField(context, path, typeof value === 'string' ? value : '', label)
        .attr('type', 'text')
        .attr('placeholder', typeof fallback === 'string' && value === null ? fallback : undefined)
        .class(styles.field)
    case 'nullable': {
      const on = value !== null
      return h.div
        .class(styles.nullable)
        .children(switchView(context, [...path, '$on'], on, `${label} on`, on ? 'On' : 'Off'), on ? control(context, shape.inner, path, label, optional) : [])
    }
    case 'object': {
      const known = shape.source === undefined ? undefined : context.sourceOf?.(shape.source)
      return shape.source === undefined || known === undefined
        ? objectView(context, shape, path, label)
        : sourceTable(context, shape, shape.source, known, path, label)
    }
    case 'union': {
      const index = variantIndex(shape, value)
      const chosen = shape.variants[index]
      return h.div
        .class(styles.nullable)
        .attr('data-setting-union', context.key)
        .children(
          SelectField(h, {
            key: context.idOf([...path, '$kind']),
            props: {
              id: context.idOf([...path, '$kind']),
              label: `${label} kind`,
              value: chosen?.label ?? '',
              placeholder: 'Pick one',
              wide: true,
              options: [...(optional && index !== -1 ? [unsetOption] : []), ...shape.variants.map(variant => ({ value: variant.label, label: variant.label }))],
            },
            onEmit: event => {
              if (event.value === '') return context.events.unset(path)
              const variant = shape.variants.find(entry => entry.label === event.value) ?? shape.variants[0]
              return context.events.set(path, variant === undefined ? null : defaultFor(variant.shape))
            },
          }),
          chosen === undefined
            ? []
            : chosen.shape.kind === 'object'
              ? objectView(context, chosen.shape, path, label, shape.tag)
              : control(context, chosen.shape, path, label, optional),
        )
    }
    case 'list': {
      const items = listEntries(value)
      const known = shape.source === undefined ? undefined : context.sourceOf?.(shape.source)
      if (known !== undefined) return sourceList(context, path, label, items, known)
      if (shape.item.kind === 'string' && !shape.item.secret) return tokenList(context, path, label, items)
      if (shape.item.kind === 'object' && shape.item.source === undefined) return objectList(context, shape.item, path, label, items)
      const itemLabel = (index: number) => `${label} item ${index + 1}`
      return h.div
        .class(styles.nullable)
        .attr('data-setting-list', context.key)
        .children(
          items.length === 0
            ? h.p.class(styles.empty).children('None')
            : h.ul.class(styles.list).children(
                items.map((_item, index) =>
                  h.li.class(styles.item).children(
                    h.div.class(styles.grow).children(control(context, shape.item, [...path, String(index)], itemLabel(index), false)),
                    h.button
                      .attr('type', 'button')
                      .class(styles.smallButton)
                      .attr('aria-label', `Remove ${itemLabel(index)}`)
                      .on('click', () => context.events.set(path, removeAt(value, String(index))))
                      .children('Remove'),
                  ),
                ),
              ),
          h.button
            .attr('type', 'button')
            .class(styles.smallButton, styles.addButton)
            .attr('data-setting-add', context.key)
            .on('click', () => context.events.set(path, [...items, defaultFor(shape.item)]))
            .children('Add'),
        )
    }
    case 'record':
      return recordView(context, shape.value, path, label)
    case 'json':
      // VS Code's "Edit in settings.json": raw JSON is the way out for a shape no control draws, one closed line until
      // asked for; a refused value opens it so the reason sits next to the text being fixed.
      return h.details
        .class(styles.jsonDisclosure)
        .attr('data-json-disclosure', context.key)
        .attr('open', context.invalid ? '' : undefined)
        .children(
          h.summary.class(styles.jsonSummary).children('Edit as JSON', h.span.class(styles.jsonState).children(jsonState(value))),
          h.textarea
            .class(styles.json)
            .attr('rows', '3')
            .attr('id', context.idOf(path))
            .attr('aria-label', `${label} (JSON)`)
            .attr('aria-invalid', String(context.invalid))
            .value(context.draftOf(path) ?? (value === null ? '' : JSON.stringify(value, null, 2)))
            .on('input', ({ value: text }) => context.events.edited(path, text))
            .on('change', ({ value: text }) => context.events.committed(path, text)),
        )
  }
}

/**
 * The control a plugin contributes for a format (`SettingControl`, the secrets plugin's alias picker): only its first
 * item draws, handed the setting and its value, and its `SettingChanged` is the field's edit. While no plugin draws the
 * format (the secrets plugin off) the field keeps the default control.
 */
const contributedControl = <Msg>(context: FieldContext<Msg>, path: ReadonlyArray<string>, label: string, value: Schema.Json): Control<Msg> => {
  return context.h.div
    .class(styles.grow)
    .attr('data-setting-control', [context.key, ...path].join('/'))
    .children(
      slotItems(context.h, {
        // The slot `settingControlSlot` names, written out so the slot catalog's check finds where it is drawn.
        slot: `setting.control:${secretReferenceFormat}`,
        key: context.idOf(path),
        params: { setting: [context.key, ...path].join('.'), label, value: JSON.stringify(value) },
        onEmit: event =>
          event._tag !== 'SettingChanged' ? undefined : event.value === null ? context.events.unset(path) : context.events.set(path, event.value),
      }).slice(0, 1),
    )
}

/**
 * A list of words as GitHub's topics and Linear's labels edit one: each word a token with its ×, and one field after them
 * where Enter (or leaving it) adds what was typed; an empty or repeated word adds nothing.
 */
const tokenList = <Msg>(context: FieldContext<Msg>, path: ReadonlyArray<string>, label: string, items: ReadonlyArray<Schema.Json>): Control<Msg> => {
  const h = context.h
  const words = items.flatMap(item => (typeof item === 'string' ? [item] : []))
  const entryPath = [...path, '$new']
  return h.div
    .class(styles.tokens)
    .attr('data-setting-list', context.key)
    .children(
      words.map((word, index) =>
        h.span
          .key(`${index}:${word}`)
          .class(styles.token)
          .attr('data-setting-token', word)
          .children(
            word,
            h.button
              .attr('type', 'button')
              .class(styles.tokenRemove)
              .attr('aria-label', `Remove ${word}`)
              .on('click', () =>
                context.events.set(
                  path,
                  words.filter((_, at) => at !== index),
                ),
              )
              .children('×'),
          ),
      ),
      h.input
        .attr('type', 'text')
        .class(styles.tokenEntry)
        .attr('id', context.idOf(entryPath))
        .attr('aria-label', `Add to ${label}`)
        .attr('placeholder', 'Add…')
        .attr('autocomplete', 'off')
        .attr('spellcheck', 'false')
        .value(context.draftOf(entryPath) ?? '')
        .on('input', ({ value: text }) => context.events.edited(entryPath, text))
        .on('change', ({ value: text }) => {
          const word = text.trim()
          return word === '' || words.includes(word) ? context.events.edited(entryPath, '') : context.events.set(path, [...words, word])
        }),
    )
}

/** A value a new entry's field types out (a word, a number); any other kind starts from its default once the key is in. */
const typedValue = (shape: Shape) => shape.kind === 'number' || shape.kind === 'string'

/**
 * A map of names to values as VS Code's object-setting table and dshfiles' RecordInput edit one: one row per entry with
 * its key read as code, its value's control and a ×; then a Key and a Value field and Add, which stays off until the key
 * is new and the value typed, so an empty entry is never sent to be refused. Enter in either field adds it.
 */
const recordView = <Msg>(context: FieldContext<Msg>, valueShape: Shape, path: ReadonlyArray<string>, label: string): Control<Msg> => {
  const h = context.h
  const value = getIn(context.root, path)
  const entries = recordEntries(value)
  // A value that may be null (`cli.aliases`' removal marker) is still edited as its text.
  const shape = valueShape.kind === 'nullable' ? valueShape.inner : valueShape
  const keyPath = [...path, '$new', 'key']
  const valuePath = [...path, '$new', 'value']
  const typedKey = (context.draftOf(keyPath) ?? '').trim()
  const typedText = context.draftOf(valuePath) ?? ''
  const typed = typedValue(shape)
  const next = typed ? (typedText.trim() === '' ? Option.none() : parseText(shape, typedText)) : Option.some(defaultFor(shape))
  const fresh = typedKey !== '' && !entries.some(([name]) => name === typedKey)
  const add = fresh && Option.isSome(next) ? context.events.set(path, setIn(value ?? {}, [typedKey], next.value)) : undefined
  const onEnter = ({ key }: { readonly key: string }) => (key === 'Enter' ? add : undefined)
  const newField = (at: ReadonlyArray<string>, placeholder: string, text: string) =>
    h.input
      .attr('type', 'text')
      .class(at === keyPath ? styles.entryKeyField : styles.field)
      .attr('id', context.idOf(at))
      .attr('aria-label', `New ${label} ${placeholder.toLowerCase()}`)
      .attr('placeholder', placeholder)
      .attr('autocomplete', 'off')
      .attr('spellcheck', 'false')
      .value(text)
      .on('input', ({ value: entered }) => context.events.edited(at, entered))
      .on('keydown', onEnter)
  return h.ul
    .class(styles.entries)
    .attr('data-setting-record', context.key)
    .children(
      entries.map(([name]) =>
        h.li
          .key(name)
          .class(styles.entry)
          .children(
            h.span
              .class(styles.entryKey)
              .attr('data-setting-entry-key', `${context.key}/${[...path, name].join('/')}`)
              .attr('data-tip', name)
              .children(name),
            h.div.class(styles.grow).children(control(context, shape, [...path, name], `${label} ${name}`)),
            h.button
              .attr('type', 'button')
              .class(styles.entryRemove)
              .attr('aria-label', `Remove ${name}`)
              .on('click', () => context.events.set(path, removeAt(value, name)))
              .children('×'),
          ),
      ),
      h.li
        .key('$new')
        .class(styles.entry, styles.entryNew)
        .children(
          newField(keyPath, 'Key', context.draftOf(keyPath) ?? ''),
          typed ? newField(valuePath, 'Value', typedText) : h.span.class(styles.grow),
          h.button
            .attr('type', 'button')
            .class(styles.smallButton)
            .attr('data-setting-add', context.key)
            .attr('disabled', add === undefined ? '' : undefined)
            .on('click', () => add)
            .children('Add'),
        ),
    )
}

const objectFieldsOf = (shape: Shape) => (shape.kind === 'object' ? shape.fields : [])

/** What names an item in its row and its Remove: its first filled text (a `secret:` reference without the prefix), else `fallback`. */
const itemTitle = (shape: ObjectShape, value: Schema.Json): { readonly field: string; readonly text: string } | undefined => {
  for (const field of shape.fields) {
    const inner = getIn(value, [field.name])
    if (field.shape.kind === 'string' && typeof inner === 'string' && inner.trim() !== '') return { field: field.name, text: inner.replace(/^secret:/u, '') }
  }
  return undefined
}

/** The rest of an item in one line, nested groups included: `local · Human`. */
const itemSummary = (fields: ReadonlyArray<ObjectField>, value: Schema.Json, skip?: string): ReadonlyArray<string> =>
  fields.flatMap(field => {
    if (field.name === skip) return []
    const inner = getIn(value, [field.name])
    if (inner === null) return []
    if (field.shape.kind === 'object') return itemSummary(objectFieldsOf(field.shape), inner)
    if (field.shape.kind === 'enum') return [optionLabel(field.shape, inner)]
    if (Array.isArray(inner)) return inner.length === 0 ? [] : [inner.map(display).join(', ')]
    const text = typeof inner === 'object' ? '' : display(inner)
    return text === '' ? [] : [text]
  })

/**
 * A list of objects (`server.tokens`) as VS Code's object-setting table, Linear's and GitHub's settings lists show one: a
 * row per item, named by its first text and summed up in one line, opened in place to edit its fields, a nested group's
 * fields drawn under its name without a box of their own. Add appends an item from its defaults, which opens.
 */
const objectList = <Msg>(
  context: FieldContext<Msg>,
  shape: ObjectShape,
  path: ReadonlyArray<string>,
  label: string,
  items: ReadonlyArray<Schema.Json>,
): Control<Msg> => {
  const h = context.h
  const value = getIn(context.root, path)
  return h.div
    .class(styles.nullable)
    .attr('data-setting-list', context.key)
    .children(
      items.length === 0
        ? h.p.class(styles.empty).children('None')
        : h.ul.class(styles.entries).children(
            items.map((item, index) => {
              const at = [...path, String(index)]
              const marker = `${context.key}/${at.join('/')}`
              const title = itemTitle(shape, item)
              const name = title?.text ?? `${SettingsGroups.labelOf(context.key.split('.').pop() ?? label)} ${index + 1}`
              const summary = itemSummary(shape.fields, item, title?.field).join(' · ')
              return h.li
                .key(String(index))
                .class(styles.entry, styles.entryItem)
                .children(
                  h.details
                    .class(styles.objectItem)
                    .attr('data-setting-item', marker)
                    .attr('open', (title === undefined && summary === '') || context.invalid ? '' : undefined)
                    .children(
                      h.summary
                        .class(styles.overrideHead)
                        .children(
                          h.span.class(styles.overrideChevron).attr('aria-hidden', 'true'),
                          h.span.class(styles.subName).attr('data-setting-item-title', marker).children(name),
                          h.span.class(styles.overrideSummary).attr('data-setting-item-summary', marker).children(summary),
                        ),
                      h.div.class(styles.overrideBody).children(objectView(context, shape, at, `${label} ${name}`)),
                    ),
                  h.button
                    .attr('type', 'button')
                    .class(styles.entryRemove)
                    .attr('aria-label', `Remove ${name}`)
                    .on('click', () => context.events.set(path, removeAt(value, String(index))))
                    .children('×'),
                )
            }),
          ),
      h.button
        .attr('type', 'button')
        .class(styles.smallButton, styles.addButton)
        .attr('data-setting-add', context.key)
        .on('click', () => context.events.set(path, [...items, defaultFor(shape)]))
        .children('Add'),
    )
}

const dragType = 'application/x-maocode-setting-pick'

const textsOf = (value: Schema.Json): ReadonlyArray<string> => listEntries(value).flatMap(item => (typeof item === 'string' ? [item] : []))

/** `ids` with `id` moved to `index` (clamped): what a drag, a move button or Alt+arrow asks for. */
const moved = (ids: ReadonlyArray<string>, id: string, index: number): ReadonlyArray<string> => {
  const rest = ids.filter(each => each !== id)
  const at = Math.min(Math.max(index, 0), rest.length)
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

/**
 * One row of a list of known ids: the grip a mouse drags (Linear's, Notion's), its name with the id beside it when they
 * differ, the row's own toggles, then Move up / Move down for a keyboard (Alt+↑/↓ on the row) and a finger.
 */
const pickRow = <Msg>(
  context: FieldContext<Msg>,
  row: {
    readonly item: SourceItem
    readonly ids: ReadonlyArray<string>
    readonly reorder: (ids: ReadonlyArray<string>) => Msg
    readonly label: string
    readonly flags?: ReadonlyArray<{ readonly name: string; readonly on: boolean; readonly toggle: Msg }>
    readonly remove?: Msg
  },
): Control<Msg> => {
  const h = context.h
  const index = row.ids.indexOf(row.item.id)
  const move = (step: 1 | -1) => row.reorder(moved(row.ids, row.item.id, index + step))
  return h.li
    .key(row.item.id)
    .class(styles.pick)
    .attr('tabindex', '0')
    .attr('data-setting-pick', row.item.id)
    .attr('aria-label', `${row.item.label}, ${index + 1} of ${row.ids.length}`)
    .attr('data-flag-hidden', String(row.flags?.some(flag => flag.name === 'hidden' && flag.on) === true))
    .draggable({ [dragType]: row.item.id }, { effectAllowed: 'move' })
    .dropTarget({ accepts: [dragType], dropEffect: 'move' })
    .on('drop', drop => {
      const id = drop.data[dragType]
      if (id === undefined || id === row.item.id) return undefined
      const after = drop.height > 0 && drop.y / drop.height >= 0.5
      const target = row.ids.filter(each => each !== id).indexOf(row.item.id) + (after ? 1 : 0)
      return row.reorder(moved(row.ids, id, target))
    })
    .on(
      'keydown',
      key => {
        if (!key.alt) return undefined
        if (key.key === 'ArrowUp' && index > 0) return move(-1)
        if (key.key === 'ArrowDown' && index < row.ids.length - 1) return move(1)
        return undefined
      },
      { preventDefault: false },
    )
    .children(
      h.span.class(gripGlyph, styles.pickGrip).attr('aria-hidden', 'true'),
      h.span
        .class(styles.pickName)
        .attr('data-pick-name', row.item.id)
        .children(row.item.label, row.item.label === row.item.id ? [] : h.span.class(styles.pickId).children(row.item.id)),
      (row.flags ?? []).map(flag =>
        h.button
          .key(flag.name)
          .attr('type', 'button')
          .class(styles.pickFlag)
          .attr('aria-pressed', String(flag.on))
          .attr('data-pick-flag', `${row.item.id}/${flag.name}`)
          .attr('aria-label', `${SettingsGroups.labelOf(flag.name)} ${row.item.label}`)
          .on('click', () => flag.toggle)
          .children(SettingsGroups.labelOf(flag.name)),
      ),
      h.button
        .attr('type', 'button')
        .class(styles.pickMove)
        .attr('aria-label', `Move ${row.item.label} up`)
        .attr('data-pick-up', row.item.id)
        .attr('disabled', index <= 0 ? '' : undefined)
        .on('click', () => move(-1))
        .children('↑'),
      h.button
        .attr('type', 'button')
        .class(styles.pickMove)
        .attr('aria-label', `Move ${row.item.label} down`)
        .attr('data-pick-down', row.item.id)
        .attr('disabled', index >= row.ids.length - 1 ? '' : undefined)
        .on('click', () => move(1))
        .children('↓'),
      row.remove === undefined
        ? []
        : h.button
            .attr('type', 'button')
            .class(styles.tokenRemove)
            .attr('aria-label', `Remove ${row.item.label}`)
            .on('click', () => row.remove)
            .children('×'),
    )
}

/**
 * An object whose `order` and `flags` lists name ids of a declared source (the status bar's chips): every known id as a
 * row, in the person's order then the source's, with a toggle per flag (Pinned, Hidden), dragged or moved into order.
 * Its other fields (Short names) follow as usual. An id the value names that the source no longer lists keeps its row.
 */
const sourceTable = <Msg>(
  context: FieldContext<Msg>,
  shape: Extract<Shape, { readonly kind: 'object' }>,
  source: SettingSource,
  known: ReadonlyArray<SourceItem>,
  path: ReadonlyArray<string>,
  label: string,
): Control<Msg> => {
  const h = context.h
  const value = getIn(context.root, path)
  const orderField = source.order
  const flags = source.flags ?? []
  const ordered = orderField === undefined ? [] : textsOf(getIn(value, [orderField]))
  const named = new Map(known.map(item => [item.id, item] as const))
  const flagged = flags.flatMap(flag => textsOf(getIn(value, [flag])))
  const ids = [...new Set([...ordered, ...known.map(item => item.id), ...flagged])]
  const items = ids.map(id => named.get(id) ?? { id, label: id })
  const rest = shape.fields.filter(field => field.name !== orderField && !flags.includes(field.name))
  return h.div
    .class(styles.nullable)
    .attr('data-setting-source', context.key)
    .children(
      items.length === 0
        ? h.p.class(styles.empty).children('None yet')
        : h.ul
            .class(styles.picks)
            .attr('aria-label', label)
            .children(
              items.map(item =>
                pickRow(context, {
                  item,
                  ids,
                  label,
                  reorder: next => context.events.set(orderField === undefined ? path : [...path, orderField], [...next]),
                  flags: flags.map(flag => {
                    const on = textsOf(getIn(value, [flag])).includes(item.id)
                    const list = textsOf(getIn(value, [flag]))
                    return {
                      name: flag,
                      on,
                      toggle: context.events.set([...path, flag], on ? list.filter(id => id !== item.id) : [...list, item.id]),
                    }
                  }),
                }),
              ),
            ),
      rest.length === 0 ? [] : objectView(context, { kind: 'object', fields: rest }, path, label),
    )
}

/** A list of ids from a declared source: the chosen ones in order (dragged or moved), each removable, then Add… with the rest. */
const sourceList = <Msg>(
  context: FieldContext<Msg>,
  path: ReadonlyArray<string>,
  label: string,
  items: ReadonlyArray<Schema.Json>,
  known: ReadonlyArray<SourceItem>,
): Control<Msg> => {
  const h = context.h
  const ids = items.flatMap(item => (typeof item === 'string' ? [item] : []))
  const named = new Map(known.map(item => [item.id, item] as const))
  const left = known.filter(item => !ids.includes(item.id))
  return h.div
    .class(styles.nullable)
    .attr('data-setting-list', context.key)
    .attr('data-setting-source', context.key)
    .children(
      ids.length === 0
        ? h.p.class(styles.empty).children('None')
        : h.ul
            .class(styles.picks)
            .attr('aria-label', label)
            .children(
              ids.map(id =>
                pickRow(context, {
                  item: named.get(id) ?? { id, label: id },
                  ids,
                  label,
                  reorder: next => context.events.set(path, [...next]),
                  remove: context.events.set(
                    path,
                    ids.filter(each => each !== id),
                  ),
                }),
              ),
            ),
      left.length === 0
        ? []
        : h.div.class(styles.pickAdd).children(
            SelectField(h, {
              key: context.idOf([...path, '$add']),
              props: {
                id: context.idOf([...path, '$add']),
                label: `Add to ${label}`,
                value: '',
                placeholder: 'Add…',
                wide: true,
                options: left.map(item => ({ value: item.id, label: item.label === item.id ? item.id : `${item.label} · ${item.id}` })),
              },
              onEmit: event => context.events.set(path, event.value === '' ? ids : [...ids, event.value]),
            }),
          ),
    )
}

type ObjectShape = Extract<Shape, { readonly kind: 'object' }>
type ObjectField = ObjectShape['fields'][number]

const fieldTitle = (field: ObjectField) => (field.title === '' ? SettingsGroups.labelOf(field.name) : field.title)

/** An optional group of fields (a per-kind override): folded to one line while set, offered by Add override while unset. */
const isOverride = (field: ObjectField): field is ObjectField & { readonly shape: ObjectShape } =>
  !field.required && field.shape.kind === 'object' && field.shape.source === undefined

/** What an override changes, in one line: `Binary /opt/claude · Args --fast --quiet`. */
const overrideSummary = (shape: ObjectShape, value: Schema.Json): string => {
  const parts = shape.fields.flatMap(field => {
    const inner = getIn(value, [field.name])
    if (inner === null) return []
    const name = fieldTitle(field)
    if (Array.isArray(inner)) return inner.length === 0 ? [] : [`${name} ${inner.map(display).join(' ')}`]
    const text = typeof inner === 'object' ? '…' : display(inner)
    return text === '' ? [] : [`${name} ${text}`]
  })
  return parts.length === 0 ? 'Nothing set yet' : parts.join(' · ')
}

/** The accent dot a value that differs from its default carries (VS Code's settings editor marks a modified row). */
const modifiedDot = <Msg>(h: Html.H<Msg>) => h.span.class(styles.modifiedDot).attr('data-modified-dot', '').attr('aria-label', 'Modified')

/**
 * The overrides of an object, folded to one line until opened (VS Code's settings editor lists an object setting's items
 * under its name, Raycast's preferences a row per field): how many kinds are overridden, with a Modified dot while any
 * is. Opened, each kind set is one folded line, its name, what it changes, the layer it comes from and its Reset; opened
 * again, its fields, the unset ones showing their default as a placeholder. A new, empty one opens. The kinds nobody
 * overrides draw no box: one Add override picks among them (VS Code's Add Item). On a phone a kind opens as a sheet.
 */
const overridesView = <Msg>(
  context: FieldContext<Msg>,
  fields: ReadonlyArray<ObjectField & { readonly shape: ObjectShape }>,
  path: ReadonlyArray<string>,
  label: string,
): ReadonlyArray<Control<Msg>> => {
  const h = context.h
  if (fields.length === 0) return []
  const set = fields.filter(field => getIn(context.root, [...path, field.name]) !== null)
  const unset = fields.filter(field => !set.includes(field))
  const marker = `${context.key}${path.length === 0 ? '' : `/${path.join('/')}`}`
  const kinds = set.map(field => {
    const at = [...path, field.name]
    const value = getIn(context.root, at)
    const kind = `${context.key}/${at.join('/')}`
    const empty = overrideSummary(field.shape, value) === 'Nothing set yet'
    const layer = context.layerOf?.(at)
    return h.div
      .key(field.name)
      .class(styles.overrideRow)
      .children(
        h.details
          .class(styles.override)
          .attr('data-setting-override', kind)
          .attr('open', empty || context.invalid ? '' : undefined)
          .children(
            h.summary
              .class(styles.overrideHead)
              .attr('data-tip', field.name)
              .children(
                h.span.class(styles.overrideChevron).attr('aria-hidden', 'true'),
                modifiedDot(h),
                h.span.class(styles.subName).children(fieldTitle(field)),
                h.span.class(styles.overrideSummary).attr('data-setting-override-summary', kind).children(overrideSummary(field.shape, value)),
                layer === undefined ? null : h.span.class(styles.overrideLayer).attr('data-setting-override-layer', kind).children(layer),
              ),
            h.div.class(styles.overrideBody).children(objectView(context, field.shape, at, `${label} ${field.name}`)),
          ),
        h.button
          .attr('type', 'button')
          .class(styles.smallButton)
          .attr('aria-label', `Reset the ${fieldTitle(field)} override`)
          .on('click', () => context.events.unset(at))
          .children('Reset'),
      )
  })
  return [
    h.details
      .key('$overrides')
      .class(styles.overrides)
      .attr('data-setting-overrides', marker)
      .attr('open', context.invalid ? '' : undefined)
      .children(
        h.summary
          .class(styles.overrideHead)
          .attr('data-setting-overrides-summary', marker)
          .children(
            h.span.class(styles.overrideChevron).attr('aria-hidden', 'true'),
            set.length === 0 ? null : modifiedDot(h),
            h.span.class(styles.overridesCount).children(`${set.length} of ${fields.length} ${fields.length === 1 ? 'kind' : 'kinds'} overridden`),
          ),
        h.div.class(styles.overridesBody).children(
          ...kinds,
          unset.length === 0
            ? null
            : h.div.class(styles.pickAdd).children(
                SelectField(h, {
                  key: context.idOf([...path, '$add']),
                  props: {
                    id: context.idOf([...path, '$add']),
                    label: `Add a ${label} override`,
                    value: '',
                    placeholder: 'Add override…',
                    wide: true,
                    options: unset.map(field => ({ value: field.name, label: fieldTitle(field) })),
                  },
                  onEmit: event => {
                    const field = unset.find(entry => entry.name === event.value)
                    return field === undefined ? undefined : context.events.set([...path, field.name], defaultFor(field.shape))
                  },
                }),
              ),
        ),
      ),
  ]
}

/**
 * A struct's fields, each with its name, its description and its own control; `omit` leaves out the field a union uses as
 * its tag. A group nested in a group (a token's participant) is not boxed again: its fields sit under its name.
 */
const objectView = <Msg>(
  context: FieldContext<Msg>,
  shape: ObjectShape,
  path: ReadonlyArray<string>,
  label: string,
  omit?: string,
  boxed = true,
): Control<Msg> => {
  const h = context.h
  const overrides = shape.fields.filter(isOverride)
  return (boxed ? h.fieldset.class(styles.group) : h.div.class(styles.subgroup)).attr('data-setting-group', context.key).children(
    shape.fields.flatMap(field => {
      if (field.name === omit || isOverride(field)) return []
      return [
        h.div
          .key(field.name)
          .class(styles.subfield)
          .attr('data-wide', String(isWide(field.shape)))
          .children(
            // A person reads the field's name; its key stays in the tooltip, as a whole setting's does.
            h.label
              .class(styles.subLabel)
              .attr('for', context.idOf([...path, field.name]))
              .attr('data-tip', field.name)
              .children(
                h.span.class(styles.subName).children(fieldTitle(field)),
                field.description === ''
                  ? []
                  : h.span
                      .class(styles.subDescription)
                      .attr('data-setting-description', `${context.key}/${[...path, field.name].join('/')}`)
                      .children(...descriptionNodes(h, field.description)),
              ),
            field.shape.kind === 'object' && field.shape.source === undefined
              ? objectView(context, field.shape, [...path, field.name], `${label} ${field.name}`, undefined, false)
              : control(context, field.shape, [...path, field.name], `${label} ${field.name}`, !field.required, field.default),
          ),
      ]
    }),
    overridesView(context, overrides, path, label),
  )
}

/** The control for one value, from its shape; `root` is the whole value the form shows and `path` where that value sits in it. */
export const shapeControl = <Msg>(options: {
  readonly h: Html.H<Msg>
  readonly shape: Shape
  readonly root: Schema.Json
  readonly path?: ReadonlyArray<string>
  readonly key: string
  readonly label: string
  readonly unit?: string | undefined
  readonly invalid: boolean
  readonly optional?: boolean
  readonly idOf: (path: ReadonlyArray<string>) => string
  readonly draftOf: (path: ReadonlyArray<string>) => string | undefined
  readonly placeholderOf?: ((path: ReadonlyArray<string>) => string | undefined) | undefined
  readonly sourceOf?: ((source: SettingSource) => ReadonlyArray<SourceItem> | undefined) | undefined
  readonly unsetLabel?: string | undefined
  readonly layerOf?: ((path: ReadonlyArray<string>) => string | undefined) | undefined
  readonly events: FieldEvents<Msg>
}): Control<Msg> =>
  control(
    {
      h: options.h,
      key: options.key,
      root: options.root,
      unit: options.unit,
      invalid: options.invalid,
      idOf: options.idOf,
      draftOf: options.draftOf,
      placeholderOf: options.placeholderOf,
      sourceOf: options.sourceOf,
      unsetLabel: options.unsetLabel,
      layerOf: options.layerOf,
      events: options.events,
    },
    options.shape,
    options.path ?? [],
    options.label,
    options.optional ?? false,
  )

/**
 * A `secret:ALIAS` reference as a plain box behind the `secret:` prefix, and as the picker over the aliases once the
 * field has read them (a reference is chosen from what the installation stores, never typed). The plain box stays in
 * the page while the picked ids are still being read, so the field is never empty for a moment.
 */
const secretField = <Msg>(context: FieldContext<Msg>, path: ReadonlyArray<string>, label: string, value: Schema.Json): Control<Msg> => {
  const h = context.h
  const picker = pickerView({
    h,
    key: context.key,
    path,
    label,
    kind: 'secret',
    value,
    invalid: context.invalid,
    optional: false,
    idOf: context.idOf,
    events: context.events,
  })
  const text = typeof value === 'string' ? value : ''
  const box = h.div.class(styles.secret).children(
    h.span.class(styles.secretPrefix).attr('aria-hidden', 'true').children('secret:'),
    h.input
      .attr('type', 'text')
      .class(styles.secretInput)
      .attr('placeholder', 'ALIAS')
      .attr('autocomplete', 'off')
      .attr('spellcheck', 'false')
      .attr('id', context.idOf(path))
      .attr('aria-label', `${label} (secret reference)`)
      .attr('aria-invalid', String(context.invalid))
      .value(context.draftOf(path) ?? text.replace(/^secret:/u, ''))
      .on('input', ({ value: alias }) => context.events.edited(path, alias))
      .on('change', ({ value: alias }) => context.events.committed(path, alias.trim() === '' ? '' : `secret:${alias.trim().replace(/^secret:/u, '')}`)),
  )
  if (picker === undefined) return box
  return h.div.class(styles.grow).children(
    h.div
      .key(`secret-picker:${context.idOf(path)}`)
      .attr('hidden', '')
      .attr('aria-hidden', 'true')
      .children(box),
    picker,
  )
}

/**
 * The picker for a text that names a model, an account or a secret (`x-kind`): a combobox over what the installation lists
 * (`models.list`, `accounts.list`, `secrets.list`), read by the field's own child, so a field never offers an id this
 * machine cannot run.
 */
const pickerView = <Msg>(options: {
  readonly h: Html.H<Msg>
  readonly key: string
  readonly path: ReadonlyArray<string>
  readonly label: string
  readonly kind: SettingKind
  /** The capabilities a model setting needs of the id it names (`x-requires`): the picker orders and marks rows by them. */
  readonly requires?: ReadonlyArray<SettingRequirement> | undefined
  readonly value: Schema.Json
  readonly invalid: boolean
  readonly optional: boolean
  readonly idOf: (path: ReadonlyArray<string>) => string
  readonly events: FieldEvents<Msg>
}): Control<Msg> => {
  const text = typeof options.value === 'string' ? options.value : ''
  const id = options.idOf(options.path)
  // The picker's events are the field's own: a pick writes the setting, and the empty row takes it back out. A value the
  // lists do not name yet keeps its own row, so a hand-set id still reads and is not lost.
  return options.h.div
    .key(`setting-picker:${id}`)
    .class(styles.grow)
    .attr('data-setting-picker', `${options.kind}:${id}`)
    .children(
      IdPicker(options.h, {
        key: `picker:${id}`,
        props: {
          id,
          label: options.label,
          value: text,
          invalid: options.invalid,
          kind: options.kind,
          // What the Schema says the id must do (`x-requires`): the picker offers those first and marks the rest.
          requires: options.requires ?? [],
          clearable: options.optional,
        },
        onEmit: ({ value }): Msg | undefined =>
          value === undefined ? undefined : value === null ? options.events.unset(options.path) : options.events.set(options.path, value),
      }),
    )
}

export { fieldId }
