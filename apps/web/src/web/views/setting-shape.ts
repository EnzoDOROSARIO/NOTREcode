import { Option, Schema } from 'effect'

/**
 * What a setting's JSON Schema (as `config.schema` sends it, from `Schema.toJsonSchemaDocument`) asks the form to draw:
 * a switch, a select, a bounded number, a text or `secret:` reference, a list, a record, a group of fields, a value that
 * may be off (`null`), or JSON when the shape is none of those. Pure, so the form and its tests share it.
 */
export type Shape =
  | { readonly kind: 'boolean' }
  | { readonly kind: 'enum'; readonly options: ReadonlyArray<Schema.Json> }
  | { readonly kind: 'number'; readonly integer: boolean; readonly minimum?: number; readonly maximum?: number }
  | { readonly kind: 'string'; readonly secret: boolean }
  | { readonly kind: 'list'; readonly item: Shape }
  | { readonly kind: 'record'; readonly value: Shape }
  | { readonly kind: 'object'; readonly fields: ReadonlyArray<ObjectField> }
  | { readonly kind: 'nullable'; readonly inner: Shape }
  | { readonly kind: 'json' }

export interface ObjectField {
  readonly name: string
  readonly shape: Shape
  readonly required: boolean
  readonly description: string
}

const JsonObject = Schema.Record(Schema.String, Schema.Json)
type JsonObject = typeof JsonObject.Type

const asObject = (value: unknown): JsonObject | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(JsonObject)(value))
const asArray = (value: unknown): ReadonlyArray<Schema.Json> => Option.getOrElse(Schema.decodeUnknownOption(Schema.Array(Schema.Json))(value), () => [])
const asNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

/** Effect encodes `Schema.Number` as a number or one of these strings; the form only offers finite numbers. */
const nonFinite = (branch: JsonObject) => {
  const values = asArray(branch['enum'])
  return branch['type'] === 'string' && values.length > 0 && values.every(value => value === 'Infinity' || value === '-Infinity' || value === 'NaN')
}

/** `Schema.Int` carries the safe-integer range as bounds: that is no bound a person picked. */
const picked = (bound: number | undefined) => (bound === undefined || Math.abs(bound) >= Number.MAX_SAFE_INTEGER ? undefined : bound)

const primitive = (shape: Shape) => shape.kind === 'boolean' || shape.kind === 'enum' || shape.kind === 'number' || shape.kind === 'string'

const numberShape = (schema: JsonObject, integer: boolean): Shape => {
  const exclusiveMinimum = asNumber(schema['exclusiveMinimum'])
  const exclusiveMaximum = asNumber(schema['exclusiveMaximum'])
  const step = integer ? 1 : 0
  const minimum = picked(asNumber(schema['minimum']) ?? (exclusiveMinimum === undefined ? undefined : exclusiveMinimum + step))
  const maximum = picked(asNumber(schema['maximum']) ?? (exclusiveMaximum === undefined ? undefined : exclusiveMaximum - step))
  return { kind: 'number', integer, ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) }
}

const unionShape = (branches: ReadonlyArray<JsonObject>, secret: boolean): Shape => {
  const kept = branches.filter(branch => !nonFinite(branch))
  const withoutNull = kept.filter(branch => branch['type'] !== 'null')
  const inner: Shape =
    withoutNull.length === 1 && withoutNull[0] !== undefined
      ? shapeOf(withoutNull[0], { secret })
      : withoutNull.length > 0 && withoutNull.every(branch => Array.isArray(branch['enum']) || 'const' in branch)
        ? { kind: 'enum', options: withoutNull.flatMap(branch => ('const' in branch ? [branch['const'] ?? null] : asArray(branch['enum']))) }
        : { kind: 'json' }
  return withoutNull.length < kept.length && inner.kind !== 'json' ? { kind: 'nullable', inner } : inner
}

const shapeOf = (schema: Schema.Json, options: { readonly secret: boolean } = { secret: false }): Shape => {
  const object = asObject(schema)
  if (object === undefined) return { kind: 'json' }
  const union = object['anyOf'] ?? object['oneOf']
  if (Array.isArray(union))
    return unionShape(
      union.flatMap(branch => {
        const decoded = asObject(branch)
        return decoded === undefined ? [] : [decoded]
      }),
      options.secret,
    )
  if ('const' in object) return { kind: 'enum', options: [object['const'] ?? null] }
  if (Array.isArray(object['enum'])) return { kind: 'enum', options: object['enum'] }
  const type = object['type']
  if (Array.isArray(type) && type.length === 2 && type.includes('null')) {
    const other = type.find(entry => entry !== 'null')
    return other === undefined ? { kind: 'json' } : { kind: 'nullable', inner: shapeOf({ ...object, type: other }, options) }
  }
  if (type === 'boolean') return { kind: 'boolean' }
  if (type === 'integer') return numberShape(object, true)
  if (type === 'number') return numberShape(object, false)
  if (type === 'string') return { kind: 'string', secret: options.secret }
  if (type === 'array') {
    const item = shapeOf(object['items'] ?? {}, options)
    return primitive(item) ? { kind: 'list', item } : { kind: 'json' }
  }
  const properties = asObject(object['properties'])
  if (properties !== undefined && Object.keys(properties).length > 0) {
    const required = new Set(asArray(object['required']).filter(name => typeof name === 'string'))
    return {
      kind: 'object',
      fields: Object.entries(properties).map(([name, field]) => {
        const description = asObject(field)?.['description']
        return { name, shape: shapeOf(field, options), required: required.has(name), description: typeof description === 'string' ? description : '' }
      }),
    }
  }
  const additional = asObject(object['additionalProperties'])
  if (type === 'object' && additional !== undefined) {
    const value = shapeOf(additional, options)
    return primitive(value) ? { kind: 'record', value } : { kind: 'json' }
  }
  return { kind: 'json' }
}

/** Whether the field needs the row's full width (a group, a list, a record or JSON) instead of the control column. */
const isWide = (shape: Shape): boolean =>
  shape.kind === 'object' || shape.kind === 'list' || shape.kind === 'record' || shape.kind === 'json' || (shape.kind === 'nullable' && isWide(shape.inner))

/** The value a field starts from when it is switched on or added. */
const defaultFor = (shape: Shape): Schema.Json => {
  switch (shape.kind) {
    case 'boolean':
      return false
    case 'enum':
      return shape.options[0] ?? null
    case 'number':
      return shape.minimum ?? 0
    case 'string':
      return ''
    case 'list':
      return []
    case 'record':
      return {}
    case 'object':
      return Object.fromEntries(shape.fields.filter(field => field.required).map(field => [field.name, defaultFor(field.shape)]))
    case 'nullable':
    case 'json':
      return null
  }
}

/** The shape at a path inside a field (object fields by name, list and record entries by key). */
const shapeAt = (shape: Shape, path: ReadonlyArray<string>): Shape | undefined => {
  const [head, ...rest] = path
  if (head === undefined) return shape
  switch (shape.kind) {
    case 'nullable':
      return shapeAt(shape.inner, path)
    case 'object': {
      const field = shape.fields.find(entry => entry.name === head)
      return field === undefined ? undefined : shapeAt(field.shape, rest)
    }
    case 'list':
      return shapeAt(shape.item, rest)
    case 'record':
      return shapeAt(shape.value, rest)
    default:
      return undefined
  }
}

/** `value` with the entry at `path` replaced (an array index or an object key); missing containers are created. */
const setIn = (value: Schema.Json, path: ReadonlyArray<string>, next: Schema.Json): Schema.Json => {
  const [head, ...rest] = path
  if (head === undefined) return next
  if (Array.isArray(value)) {
    const index = Number(head)
    return value.map((entry, position) => (position === index ? setIn(entry, rest, next) : entry))
  }
  const object = asObject(value) ?? {}
  return { ...object, [head]: setIn(object[head] ?? null, rest, next) }
}

const getIn = (value: Schema.Json, path: ReadonlyArray<string>): Schema.Json => {
  const [head, ...rest] = path
  if (head === undefined) return value
  if (Array.isArray(value)) return getIn(value[Number(head)] ?? null, rest)
  return getIn(asObject(value)?.[head] ?? null, rest)
}

/** A text field's text as the value its shape takes; `none` when it cannot be one (a word in a number field). */
const parseText = (shape: Shape, text: string): Option.Option<Schema.Json> => {
  switch (shape.kind) {
    case 'number': {
      const parsed = Number(text)
      return text.trim() === '' || !Number.isFinite(parsed) ? Option.none() : Option.some(parsed)
    }
    case 'boolean':
      return Option.some(text === 'true')
    case 'string':
      return Option.some(text)
    case 'enum':
      return Option.fromNullishOr(shape.options.find(option => display(option) === text))
    case 'nullable':
      return text.trim() === '' ? Option.some(null) : parseText(shape.inner, text)
    default:
      return Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(text)
  }
}

const display = (value: Schema.Json): string => (typeof value === 'string' ? value : JSON.stringify(value))

const label = (path: ReadonlyArray<string>) => (path.length === 0 ? 'The value' : path.join('.'))

const bounds = (shape: Extract<Shape, { readonly kind: 'number' }>) =>
  shape.minimum !== undefined && shape.maximum !== undefined
    ? `from ${shape.minimum} to ${shape.maximum}`
    : shape.minimum !== undefined
      ? `of at least ${shape.minimum}`
      : shape.maximum !== undefined
        ? `of at most ${shape.maximum}`
        : ''

/**
 * What is wrong with a value before it is sent, with what to enter instead; the runtime's own refusal (with its hint)
 * still shows for what only it knows (a missing secret, a project-only key).
 */
const problemOf = (shape: Shape, value: Schema.Json, path: ReadonlyArray<string> = []): string | undefined => {
  switch (shape.kind) {
    case 'number': {
      if (typeof value !== 'number') return `${label(path)} is not a number. Enter a ${shape.integer ? 'whole ' : ''}number ${bounds(shape)}, or Reset.`
      const outside = (shape.minimum !== undefined && value < shape.minimum) || (shape.maximum !== undefined && value > shape.maximum)
      if (outside || (shape.integer && !Number.isInteger(value)))
        return `${label(path)} must be a ${shape.integer ? 'whole ' : ''}number ${bounds(shape)}. Enter one in that range, or Reset.`
      return undefined
    }
    case 'string':
      return shape.secret && typeof value === 'string' && value !== '' && !value.startsWith('secret:')
        ? `${label(path)} holds credentials as a reference: enter secret:ALIAS and set MAOCODE_SECRET_ALIAS in the environment.`
        : undefined
    case 'nullable':
      return value === null ? undefined : problemOf(shape.inner, value, path)
    case 'object':
      for (const field of shape.fields) {
        const entry = asObject(value)?.[field.name]
        if (entry === undefined) {
          if (field.required) return `${label([...path, field.name])} is required. Fill it in, or Reset.`
          continue
        }
        const problem = problemOf(field.shape, entry, [...path, field.name])
        if (problem !== undefined) return problem
      }
      return undefined
    case 'list':
      return asArray(value).reduce<string | undefined>((found, entry, index) => found ?? problemOf(shape.item, entry, [...path, String(index)]), undefined)
    case 'record':
      return Object.entries(asObject(value) ?? {}).reduce<string | undefined>(
        (found, [key, entry]) =>
          found ?? (key.trim() === '' ? `${label(path)} has an entry without a name. Name it, or remove it.` : problemOf(shape.value, entry, [...path, key])),
        undefined,
      )
    default:
      return undefined
  }
}

/** Entries of a record value in insertion order; the form edits them as rows. */
const recordEntries = (value: Schema.Json): ReadonlyArray<readonly [string, Schema.Json]> => Object.entries(asObject(value) ?? {})

/** A record with the entry `from` renamed to `to`, keeping its place. */
const renameKey = (value: Schema.Json, from: string, to: string): Schema.Json =>
  Object.fromEntries(recordEntries(value).map(([key, entry]) => [key === from ? to : key, entry]))

const removeAt = (value: Schema.Json, key: string): Schema.Json =>
  Array.isArray(value) ? value.filter((_entry, index) => index !== Number(key)) : Object.fromEntries(recordEntries(value).filter(([name]) => name !== key))

/** Reading a setting's shape from its JSON Schema and editing a value of that shape. */
export class SettingShape {
  static readonly of = shapeOf
  static readonly isWide = isWide
  static readonly defaultFor = defaultFor
  static readonly at = shapeAt
  static readonly setIn = setIn
  static readonly getIn = getIn
  static readonly parseText = parseText
  static readonly display = display
  static readonly problemOf = problemOf
  static readonly recordEntries = recordEntries
  static readonly listEntries = asArray
  static readonly renameKey = renameKey
  static readonly removeAt = removeAt
}
