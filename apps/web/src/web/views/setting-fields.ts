import type { Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { css } from '../design/css.ts'
import { type Shape, SettingShape } from './setting-shape.ts'

const { defaultFor, display, getIn, isWide, listEntries, recordEntries, removeAt, renameKey, setIn, variantIndex } = SettingShape

/**
 * One control per setting value, drawn from its Schema's shape (`setting-shape.ts`): a switch for a boolean, a select
 * for literals and for a union of kinds, a number field with its bounds, a text or `secret:` reference field, a list
 * editor, a record editor, a group of fields for a struct, an on/off switch in front of a value that may be `null`, and
 * JSON only for a shape none of these draws. Shared by Settings and the plugin manager's config form, so a plugin's
 * Schema gets the same controls wherever it is edited.
 */

const fieldBase = {
  boxSizing: 'border-box',
  width: '100%',
  minWidth: 0,
  minHeight: '32px',
  paddingBlock: 0.5,
  paddingInline: 1,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border-strong',
  borderRadius: 'md',
  backgroundColor: 'bg-raised',
  color: 'fg',
  font: 'inherit',
  fontSize: 'md',
  _placeholder: { color: 'fg-subtle' },
  _focusVisible: { borderColor: 'accent' },
  '&[aria-invalid="true"]': { borderColor: 'danger' },
  phone: { minHeight: '44px', fontSize: 'base' },
} as const

const styles = {
  field: css.class(fieldBase),
  number: css.class(fieldBase, { width: '128px', fontVariantNumeric: 'tabular-nums' }),
  json: css.class(fieldBase, { minHeight: '64px', maxHeight: '160px', overflowY: 'auto', fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  secret: css.class({ display: 'flex', alignItems: 'stretch', minWidth: 0 }),
  secretPrefix: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRightWidth: 0,
    borderTopLeftRadius: 'md',
    borderBottomLeftRadius: 'md',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: 'sm',
  }),
  secretInput: css.class(fieldBase, { borderTopLeftRadius: 0, borderBottomLeftRadius: 0, fontFamily: 'mono', fontSize: 'sm' }),
  numberRow: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  hint: css.class({ color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  // The label row is the 32 px (44 on a phone) target; the track is 32 × 18.
  switchTarget: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    '&[aria-checked="true"]': { color: 'fg' },
    phone: { minHeight: '44px', minWidth: '44px' },
  }),
  track: css.class({
    position: 'relative',
    flex: 'none',
    width: '32px',
    height: '18px',
    borderRadius: 'full',
    backgroundColor: 'border-strong',
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
    '&::after': {
      content: '""',
      position: 'absolute',
      top: '2px',
      left: '2px',
      width: '14px',
      height: '14px',
      borderRadius: 'round',
      backgroundColor: 'bg-raised',
      boxShadow: 'control',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
      transitionTimingFunction: 'out',
    },
    '[aria-checked="true"] > &': { backgroundColor: 'accent', '&::after': { transform: 'translateX(14px)' } },
  }),
  group: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    minWidth: 0,
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
  }),
  subfield: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 220px)',
    alignItems: 'center',
    columnGap: 2,
    rowGap: 0.5,
    '&[data-wide="true"]': { gridTemplateColumns: 'minmax(0, 1fr)' },
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  subLabel: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'sm' }),
  subName: css.class({ fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  subDescription: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  item: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }),
  key: css.class(fieldBase, { flex: '0 1 160px', fontFamily: 'mono', fontSize: 'sm' }),
  grow: css.class({ flex: '1 1 auto', minWidth: 0 }),
  smallButton: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    minWidth: '32px',
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    phone: { minWidth: '44px', minHeight: '44px' },
  }),
  addButton: css.class({ alignSelf: 'flex-start' }),
  empty: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'sm' }),
  nullable: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
}

export const fieldId = (key: string, path: ReadonlyArray<string> = []) => `setting-${[key, ...path].join('--').replace(/[^A-Za-z0-9_-]/g, '-')}`

/** What a control reports: text typed in a field, the value a switch, select, Add or Remove sent, or a field taken back out. */
export interface FieldEvents<M> {
  readonly edited: (path: ReadonlyArray<string>, text: string) => M
  readonly committed: (path: ReadonlyArray<string>, text: string) => M
  readonly set: (path: ReadonlyArray<string>, value: Schema.Json) => M
  readonly unset: (path: ReadonlyArray<string>) => M
}

interface FieldContext<M> {
  readonly key: string
  /** The whole value the form shows: the last edit until it is read back, else the effective value. */
  readonly root: Schema.Json
  readonly invalid: boolean
  readonly h: HtmlBuilder<M>
  readonly idOf: (path: ReadonlyArray<string>) => string
  readonly draftOf: (path: ReadonlyArray<string>) => string | undefined
  readonly events: FieldEvents<M>
}

const textAttributes = <M>(context: FieldContext<M>, path: ReadonlyArray<string>, value: string, label: string) => {
  const h = context.h
  return [
    h.Id(context.idOf(path)),
    h.AriaLabel(label),
    h.AriaInvalid(context.invalid),
    h.Value(context.draftOf(path) ?? value),
    h.OnInput(text => context.events.edited(path, text)),
    h.OnChange(text => context.events.committed(path, text)),
  ]
}

const switchView = <M>(context: FieldContext<M>, path: ReadonlyArray<string>, checked: boolean, label: string, text: string): Html => {
  const h = context.h
  return h.button(
    [
      h.Type('button'),
      h.Role('switch'),
      h.Id(context.idOf(path)),
      h.Class(styles.switchTarget),
      h.AriaChecked(checked),
      h.AriaLabel(label),
      h.DataAttribute('setting-switch', context.key),
      h.OnClick(context.events.set(path, !checked)),
    ],
    [h.span([h.Class(styles.track), h.AriaHidden(true)], []), text],
  )
}

const boundsText = (shape: Extract<Shape, { readonly kind: 'number' }>) =>
  shape.minimum !== undefined && shape.maximum !== undefined
    ? `${shape.minimum}–${shape.maximum}`
    : shape.minimum !== undefined
      ? `≥ ${shape.minimum}`
      : shape.maximum !== undefined
        ? `≤ ${shape.maximum}`
        : ''

/** An optional field's `(default)` row: picking it takes the value back out, so the plugin or the Schema decides again. */
const unsetOption = <M>(h: HtmlBuilder<M>, selected: boolean) => h.option([h.Value(''), h.Selected(selected)], ['(default)'])

const control = <M>(context: FieldContext<M>, shape: Shape, path: ReadonlyArray<string>, label: string, optional = false): Html => {
  const h = context.h
  const value = getIn(context.root, path)
  switch (shape.kind) {
    case 'boolean':
      return switchView(context, path, value === true, label, value === true ? 'On' : 'Off')
    case 'enum': {
      const shown = display(value)
      const chosen = shape.options.some(option => display(option) === shown) ? shown : ''
      return h.select(
        [
          h.Id(context.idOf(path)),
          h.AriaLabel(label),
          h.Class(styles.field),
          h.Value(chosen),
          h.OnChange(text => (text === '' ? context.events.unset(path) : context.events.committed(path, text))),
        ],
        [
          ...shape.options.map(option => h.option([h.Value(display(option)), h.Selected(display(option) === chosen)], [display(option)])),
          ...(optional ? [unsetOption(h, chosen === '')] : []),
        ],
      )
    }
    case 'number': {
      const range = boundsText(shape)
      return h.div(
        [h.Class(styles.numberRow)],
        [
          h.input([
            h.Type('number'),
            h.Class(styles.number),
            h.InputMode(shape.integer ? 'numeric' : 'decimal'),
            ...(shape.minimum === undefined ? [] : [h.Min(String(shape.minimum))]),
            ...(shape.maximum === undefined ? [] : [h.Max(String(shape.maximum))]),
            h.Step(shape.integer ? '1' : 'any'),
            ...textAttributes(context, path, value === null ? '' : display(value), label),
          ]),
          range === '' ? null : h.span([h.Class(styles.hint), h.DataAttribute('setting-bounds', context.key)], [range]),
        ],
      )
    }
    case 'string':
      if (shape.secret) {
        const text = typeof value === 'string' ? value : ''
        return h.div(
          [h.Class(styles.secret)],
          [
            h.span([h.Class(styles.secretPrefix), h.AriaHidden(true)], ['secret:']),
            h.input([
              h.Type('text'),
              h.Class(styles.secretInput),
              h.Placeholder('ALIAS'),
              h.Autocomplete('off'),
              h.Spellcheck(false),
              h.Id(context.idOf(path)),
              h.AriaLabel(`${label} (secret reference)`),
              h.AriaInvalid(context.invalid),
              h.Value(context.draftOf(path) ?? text.replace(/^secret:/u, '')),
              h.OnInput(alias => context.events.edited(path, alias)),
              h.OnChange(alias => context.events.committed(path, alias.trim() === '' ? '' : `secret:${alias.trim().replace(/^secret:/u, '')}`)),
            ]),
          ],
        )
      }
      return h.input([h.Type('text'), h.Class(styles.field), ...textAttributes(context, path, typeof value === 'string' ? value : '', label)])
    case 'nullable': {
      const on = value !== null
      return h.div(
        [h.Class(styles.nullable)],
        [switchView(context, [...path, '$on'], on, `${label} on`, on ? 'On' : 'Off'), on ? control(context, shape.inner, path, label, optional) : null],
      )
    }
    case 'object':
      return objectView(context, shape, path, label)
    case 'union': {
      const index = variantIndex(shape, value)
      const chosen = shape.variants[index]
      return h.div(
        [h.Class(styles.nullable), h.DataAttribute('setting-union', context.key)],
        [
          h.select(
            [
              h.Id(context.idOf([...path, '$kind'])),
              h.AriaLabel(`${label} kind`),
              h.Class(styles.field),
              h.Value(chosen?.label ?? ''),
              h.OnChange(text => {
                if (text === '') return context.events.unset(path)
                const variant = shape.variants.find(entry => entry.label === text) ?? shape.variants[0]
                return context.events.set(path, variant === undefined ? null : defaultFor(variant.shape))
              }),
            ],
            [
              ...(index === -1 ? [h.option([h.Value(''), h.Selected(true), h.Disabled(true)], ['Pick one'])] : []),
              ...shape.variants.map(variant => h.option([h.Value(variant.label), h.Selected(variant.label === chosen?.label)], [variant.label])),
              ...(optional && index !== -1 ? [unsetOption(h, false)] : []),
            ],
          ),
          chosen === undefined
            ? null
            : chosen.shape.kind === 'object'
              ? objectView(context, chosen.shape, path, label, shape.tag)
              : control(context, chosen.shape, path, label, optional),
        ],
      )
    }
    case 'list': {
      const items = listEntries(value)
      const itemLabel = (index: number) => `${label} item ${index + 1}`
      return h.div(
        [h.Class(styles.nullable), h.DataAttribute('setting-list', context.key)],
        [
          items.length === 0
            ? h.p([h.Class(styles.empty)], ['None'])
            : h.ul(
                [h.Class(styles.list)],
                items.map((_item, index) =>
                  h.li(
                    [h.Class(styles.item)],
                    [
                      h.div([h.Class(styles.grow)], [control(context, shape.item, [...path, String(index)], itemLabel(index), false)]),
                      h.button(
                        [
                          h.Type('button'),
                          h.Class(styles.smallButton),
                          h.AriaLabel(`Remove ${itemLabel(index)}`),
                          h.OnClick(context.events.set(path, removeAt(value, String(index)))),
                        ],
                        ['Remove'],
                      ),
                    ],
                  ),
                ),
              ),
          h.button(
            [
              h.Type('button'),
              h.Class(`${styles.smallButton} ${styles.addButton}`),
              h.DataAttribute('setting-add', context.key),
              h.OnClick(context.events.set(path, [...items, defaultFor(shape.item)])),
            ],
            ['Add'],
          ),
        ],
      )
    }
    case 'record': {
      const entries = recordEntries(value)
      return h.div(
        [h.Class(styles.nullable), h.DataAttribute('setting-record', context.key)],
        [
          entries.length === 0
            ? h.p([h.Class(styles.empty)], ['None'])
            : h.ul(
                [h.Class(styles.list)],
                entries.map(([name]) =>
                  h.keyed('li')(
                    name,
                    [h.Class(styles.item)],
                    [
                      h.input([
                        h.Type('text'),
                        h.Class(styles.key),
                        h.AriaLabel(`${label} entry name`),
                        h.Value(name),
                        h.OnChange(next => context.events.set(path, renameKey(value, name, next))),
                      ]),
                      h.div([h.Class(styles.grow)], [control(context, shape.value, [...path, name], `${label} ${name}`, true)]),
                      h.button(
                        [
                          h.Type('button'),
                          h.Class(styles.smallButton),
                          h.AriaLabel(`Remove ${label} ${name}`),
                          h.OnClick(context.events.set(path, removeAt(value, name))),
                        ],
                        ['Remove'],
                      ),
                    ],
                  ),
                ),
              ),
          h.button(
            [
              h.Type('button'),
              h.Class(`${styles.smallButton} ${styles.addButton}`),
              h.OnClick(context.events.set(path, setIn(value ?? {}, [`entry${entries.length + 1}`], defaultFor(shape.value)))),
            ],
            ['Add'],
          ),
        ],
      )
    }
    case 'json':
      return h.textarea([
        h.Class(styles.json),
        h.Rows(3),
        ...textAttributes(context, path, value === null ? '' : JSON.stringify(value, null, 2), `${label} (JSON)`),
      ])
  }
}

/** A struct's fields, each with its name, its description and its own control; `omit` leaves out the field a union uses as its tag. */
const objectView = <M>(
  context: FieldContext<M>,
  shape: Extract<Shape, { readonly kind: 'object' }>,
  path: ReadonlyArray<string>,
  label: string,
  omit?: string,
): Html => {
  const h = context.h
  return h.fieldset(
    [h.Class(styles.group), h.DataAttribute('setting-group', context.key)],
    shape.fields.flatMap(field => {
      if (field.name === omit) return []
      return [
        h.keyed('div')(
          field.name,
          [h.Class(styles.subfield), h.DataAttribute('wide', String(isWide(field.shape)))],
          [
            h.label(
              [h.Class(styles.subLabel), h.For(context.idOf([...path, field.name]))],
              [
                h.span([h.Class(styles.subName)], [field.name]),
                field.description === '' ? null : h.span([h.Class(styles.subDescription)], [field.description]),
              ],
            ),
            control(context, field.shape, [...path, field.name], `${label} ${field.name}`, !field.required),
          ],
        ),
      ]
    }),
  )
}

/** The control for one value, from its shape; `root` is the whole value the form shows and `path` where that value sits in it. */
export const shapeControl = <M>(options: {
  readonly h: HtmlBuilder<M>
  readonly shape: Shape
  readonly root: Schema.Json
  readonly path?: ReadonlyArray<string>
  readonly key: string
  readonly label: string
  readonly invalid: boolean
  readonly optional?: boolean
  readonly idOf: (path: ReadonlyArray<string>) => string
  readonly draftOf: (path: ReadonlyArray<string>) => string | undefined
  readonly events: FieldEvents<M>
}): Html =>
  control(
    {
      h: options.h,
      key: options.key,
      root: options.root,
      invalid: options.invalid,
      idOf: options.idOf,
      draftOf: options.draftOf,
      events: options.events,
    },
    options.shape,
    options.path ?? [],
    options.label,
    options.optional ?? false,
  )
