import { describe, expect, it } from '@effect/vitest'
import { Option, Schema } from 'effect'
import { SettingShape } from '../src/web/views/setting-shape.ts'

const { defaultFor, getIn, isWide, parseText, problemOf, removeAt, renameKey, setIn, at: shapeAt, of: shapeOf } = SettingShape

/** The JSON Schema `config.schema` sends for an Effect Schema (the registry uses `toJsonSchemaDocument(...).schema`). */
const jsonOf = (schema: Schema.Top): Schema.Json =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema)))

describe('setting shapes from Effect JSON Schemas', () => {
  it('reads every primitive the settings use', () => {
    expect(shapeOf(jsonOf(Schema.Boolean))).toEqual({ kind: 'boolean' })
    expect(shapeOf(jsonOf(Schema.Literals(['ask', 'auto-edit'])))).toEqual({ kind: 'enum', options: ['ask', 'auto-edit'] })
    expect(shapeOf(jsonOf(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3600 }))))).toEqual({
      kind: 'number',
      integer: true,
      minimum: 1,
      maximum: 3600,
    })
    // Effect encodes a plain number as a number or "Infinity"/"NaN" strings: the form offers a finite number.
    expect(shapeOf(jsonOf(Schema.Number))).toEqual({ kind: 'number', integer: false })
    expect(shapeOf(jsonOf(Schema.String), { secret: true })).toEqual({ kind: 'string', secret: true })
  })

  it('reads lists, records, groups and values that may be off', () => {
    const probation = shapeOf(jsonOf(Schema.NullOr(Schema.Struct({ windowSeconds: Schema.Int, maxDefects: Schema.Int }))))
    expect(probation.kind).toBe('nullable')
    expect(probation.kind === 'nullable' && probation.inner.kind).toBe('object')
    expect(shapeAt(probation, ['windowSeconds'])).toEqual({ kind: 'number', integer: true })
    expect(shapeOf(jsonOf(Schema.Array(Schema.String)))).toEqual({ kind: 'list', item: { kind: 'string', secret: false } })
    expect(shapeOf(jsonOf(Schema.Record(Schema.String, Schema.Int)))).toEqual({ kind: 'record', value: { kind: 'number', integer: true } })
    const participant = shapeOf(
      jsonOf(Schema.Struct({ id: Schema.String, kind: Schema.Literals(['human', 'agent']), note: Schema.optionalKey(Schema.String) })),
    )
    expect(participant).toEqual({
      kind: 'object',
      fields: [
        { name: 'id', shape: { kind: 'string', secret: false }, required: true, description: '' },
        { name: 'kind', shape: { kind: 'enum', options: ['human', 'agent'] }, required: true, description: '' },
        { name: 'note', shape: { kind: 'string', secret: false }, required: false, description: '' },
      ],
    })
    expect(isWide(participant)).toBe(true)
    expect(isWide(shapeOf(jsonOf(Schema.Boolean)))).toBe(false)
  })

  it('falls back to JSON only for shapes no control draws', () => {
    expect(shapeOf(jsonOf(Schema.Array(Schema.Struct({ id: Schema.String }))))).toEqual({ kind: 'json' })
    expect(shapeOf(jsonOf(Schema.Union([Schema.String, Schema.Struct({ a: Schema.Number })])))).toEqual({ kind: 'json' })
    expect(shapeOf('not a schema')).toEqual({ kind: 'json' })
  })
})

describe('editing a setting value', () => {
  const shape = shapeOf(jsonOf(Schema.Struct({ windowSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3600 })), maxDefects: Schema.Int })))

  it('replaces a nested value, a list item and a record key', () => {
    expect(setIn({ windowSeconds: 120, maxDefects: 3 }, ['maxDefects'], 5)).toEqual({ windowSeconds: 120, maxDefects: 5 })
    expect(setIn(['a', 'b'], ['1'], 'c')).toEqual(['a', 'c'])
    expect(setIn(null, ['a', 'b'], 1)).toEqual({ a: { b: 1 } })
    expect(getIn({ a: [{ b: 2 }] }, ['a', '0', 'b'])).toBe(2)
    expect(removeAt(['a', 'b', 'c'], '1')).toEqual(['a', 'c'])
    expect(renameKey({ x: 1, y: 2 }, 'x', 'z')).toEqual({ z: 1, y: 2 })
    expect(defaultFor(shape)).toEqual({ windowSeconds: 1, maxDefects: 0 })
  })

  it('parses field text by its shape and refuses what it cannot be', () => {
    expect(parseText({ kind: 'number', integer: true }, '42')).toEqual(Option.some(42))
    expect(Option.isNone(parseText({ kind: 'number', integer: true }, 'forty'))).toBe(true)
    expect(parseText({ kind: 'enum', options: [1, 2] }, '2')).toEqual(Option.some(2))
    expect(parseText({ kind: 'nullable', inner: { kind: 'number', integer: false } }, '')).toEqual(Option.some(null))
    expect(Option.isNone(parseText({ kind: 'json' }, '{oops'))).toBe(true)
  })

  it('names the field and what to enter when a value is out of bounds or not a reference', () => {
    expect(problemOf(shape, { windowSeconds: 120, maxDefects: 3 })).toBeUndefined()
    expect(problemOf(shape, { windowSeconds: 0, maxDefects: 3 })).toBe(
      'windowSeconds must be a whole number from 1 to 3600. Enter one in that range, or Reset.',
    )
    expect(problemOf(shape, { windowSeconds: 2.5, maxDefects: 3 })).toContain('whole number')
    expect(problemOf(shape, { windowSeconds: 120 })).toBe('maxDefects is required. Fill it in, or Reset.')
    expect(problemOf({ kind: 'string', secret: true }, 'sk-live-123')).toContain('secret:ALIAS')
    expect(problemOf({ kind: 'string', secret: true }, 'secret:OPENAI')).toBeUndefined()
    expect(problemOf({ kind: 'record', value: { kind: 'number', integer: true } }, { '': 1 })).toContain('without a name')
  })
})
