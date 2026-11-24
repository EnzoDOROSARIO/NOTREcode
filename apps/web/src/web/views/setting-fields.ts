import type { EffectiveSetting, SettingInfo } from '@maocode/config/contracts'
import type { Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { css } from '../design/css.ts'
import { Message, type Model } from './config.ts'
import { type Shape, SettingShape } from './setting-shape.ts'

const { display, getIn, listEntries, recordEntries, removeAt, renameKey, setIn, defaultFor } = SettingShape

/**
 * One control per setting type, drawn from its Schema's shape (`setting-shape.ts`): a switch for a boolean, a select
 * for literals, a number field with its bounds, a text or `secret:` reference field, a list editor, a record editor,
 * a group of fields for a struct, an on/off switch in front of a value that may be `null`, and JSON only for a shape
 * none of these draws. Loaded with the Settings body (`config-body.ts`), never with the page.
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

const draftKey = (key: string, path: ReadonlyArray<string>) => `${key}::${path.join('/')}`

interface FieldContext {
  readonly model: Model
  readonly key: string
  /** The whole setting value the form shows: the last edit until it is read back, else the effective value. */
  readonly root: Schema.Json
  readonly invalid: boolean
  readonly h: HtmlBuilder<Message>
}

const textAttributes = (context: FieldContext, path: ReadonlyArray<string>, value: string, label: string) => {
  const h = context.h
  return [
    h.Id(fieldId(context.key, path)),
    h.AriaLabel(label),
    h.AriaInvalid(context.invalid),
    h.Value(context.model.drafts[draftKey(context.key, path)] ?? value),
    h.OnInput(text => Message.EditedAt({ key: context.key, path, text })),
    h.OnChange(text => Message.CommittedAt({ key: context.key, path, text })),
  ]
}

const switchView = (context: FieldContext, path: ReadonlyArray<string>, checked: boolean, label: string, text: string): Html => {
  const h = context.h
  return h.button(
    [
      h.Type('button'),
      h.Role('switch'),
      h.Id(fieldId(context.key, path)),
      h.Class(styles.switchTarget),
      h.AriaChecked(checked),
      h.AriaLabel(label),
      h.DataAttribute('setting-switch', context.key),
      h.OnClick(Message.SetAt({ key: context.key, path, value: !checked })),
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

const control = (context: FieldContext, shape: Shape, path: ReadonlyArray<string>, label: string): Html => {
  const h = context.h
  const value = getIn(context.root, path)
  switch (shape.kind) {
    case 'boolean':
      return switchView(context, path, value === true, label, value === true ? 'On' : 'Off')
    case 'enum':
      return h.select(
        [
          h.Id(fieldId(context.key, path)),
          h.AriaLabel(label),
          h.Class(styles.field),
          h.OnChange(text => Message.CommittedAt({ key: context.key, path, text })),
        ],
        shape.options.map(option => h.option([h.Value(display(option)), h.Selected(display(option) === display(value))], [display(option)])),
      )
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
              h.Id(fieldId(context.key, path)),
              h.AriaLabel(`${label} (secret reference)`),
              h.AriaInvalid(context.invalid),
              h.Value(context.model.drafts[draftKey(context.key, path)] ?? text.replace(/^secret:/u, '')),
              h.OnInput(alias => Message.EditedAt({ key: context.key, path, text: alias })),
              h.OnChange(alias =>
                Message.CommittedAt({ key: context.key, path, text: alias.trim() === '' ? '' : `secret:${alias.trim().replace(/^secret:/u, '')}` }),
              ),
            ]),
          ],
        )
      }
      return h.input([h.Type('text'), h.Class(styles.field), ...textAttributes(context, path, typeof value === 'string' ? value : '', label)])
    case 'nullable': {
      const on = value !== null
      return h.div(
        [h.Class(styles.nullable)],
        [switchView(context, [...path, '$on'], on, `${label} on`, on ? 'On' : 'Off'), on ? control(context, shape.inner, path, label) : null],
      )
    }
    case 'object':
      return h.fieldset(
        [h.Class(styles.group), h.DataAttribute('setting-group', context.key)],
        shape.fields.map(field => {
          const wide = field.shape.kind === 'object' || field.shape.kind === 'list' || field.shape.kind === 'record' || field.shape.kind === 'json'
          return h.keyed('div')(
            field.name,
            [h.Class(styles.subfield), h.DataAttribute('wide', String(wide))],
            [
              h.label(
                [h.Class(styles.subLabel), h.For(fieldId(context.key, [...path, field.name]))],
                [
                  h.span([h.Class(styles.subName)], [field.name]),
                  field.description === '' ? null : h.span([h.Class(styles.subDescription)], [field.description]),
                ],
              ),
              control(context, field.shape, [...path, field.name], `${label} ${field.name}`),
            ],
          )
        }),
      )
    case 'list': {
      const items = listEntries(value)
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
                      h.div([h.Class(styles.grow)], [control(context, shape.item, [...path, String(index)], `${label} item ${index + 1}`)]),
                      h.button(
                        [
                          h.Type('button'),
                          h.Class(styles.smallButton),
                          h.AriaLabel(`Remove ${label} item ${index + 1}`),
                          h.OnClick(Message.SetAt({ key: context.key, path, value: removeAt(value, String(index)) })),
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
              h.OnClick(Message.SetAt({ key: context.key, path, value: [...items, defaultFor(shape.item)] })),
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
                        h.OnChange(next => Message.SetAt({ key: context.key, path, value: renameKey(value, name, next) })),
                      ]),
                      h.div([h.Class(styles.grow)], [control(context, shape.value, [...path, name], `${label} ${name}`)]),
                      h.button(
                        [
                          h.Type('button'),
                          h.Class(styles.smallButton),
                          h.AriaLabel(`Remove ${label} ${name}`),
                          h.OnClick(Message.SetAt({ key: context.key, path, value: removeAt(value, name) })),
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
              h.OnClick(Message.SetAt({ key: context.key, path, value: setIn(value ?? {}, [`entry${entries.length + 1}`], defaultFor(shape.value)) })),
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

/** The control for one setting, from its shape; `root` is the value the form shows. */
export const settingControl = (options: {
  readonly model: Model
  readonly info: SettingInfo
  readonly setting: EffectiveSetting
  readonly shape: Shape
  readonly h: HtmlBuilder<Message>
}): Html =>
  control(
    {
      model: options.model,
      key: options.info.key,
      root: options.model.pending[options.info.key] ?? options.setting.value,
      invalid: options.model.errors[options.info.key] !== undefined,
      h: options.h,
    },
    options.shape,
    [],
    options.info.key,
  )
