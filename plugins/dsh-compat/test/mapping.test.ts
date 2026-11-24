import { assert, describe, it } from '@effect/vitest'
import { JsonSchema, Schema, SchemaRepresentation } from 'effect'
import { DshNaming } from '../src/naming.ts'
import { DshProfile } from '../src/profile.ts'
import { Schemastery } from '../src/schemastery.ts'

/** `@dshfiles/policies` `Config.toJSON()`, as Schemastery 3.19 serializes it (descriptions shortened). */
const policiesGraph = {
  uid: 19,
  refs: {
    '2': { type: 'string', meta: { default: '', description: 'Short name.' } },
    '5': { type: 'string', meta: { default: '*' } },
    '8': { type: 'string', meta: { default: '' } },
    '11': { type: 'string', meta: { default: '' } },
    '13': { type: 'boolean', meta: { default: true } },
    '14': { type: 'object', meta: { default: {} }, dict: { name: 2, tool: 5, match: 8, reason: 11, enabled: 13 } },
    '17': { type: 'array', meta: { default: [] }, inner: 14 },
    '19': { type: 'object', meta: { default: {}, volatile: true }, dict: { rules: 17 } },
  },
}

const presetGraph = {
  uid: 3,
  refs: {
    '1': { type: 'const', value: 'warm-stone' },
    '2': { type: 'const', value: 'moss' },
    '3': { type: 'object', dict: { preset: 4, hue: 5 } },
    '4': { type: 'union', meta: { default: 'warm-stone' }, list: [1, 2] },
    '5': { type: 'number', meta: { min: 0, max: 360 } },
  },
}

const schemaOf = (document: { readonly [key: string]: Schema.Json }) =>
  Schema.make<Schema.Codec<unknown, unknown>>(
    SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(document), { patterns: 'ignore' }).ast,
  )

describe('Schemastery → config Schema', () => {
  it('a nested object/array graph becomes JSON Schema that Effect imports and that decodes a real value', () => {
    const graph = Schemastery.decodeGraph(policiesGraph)
    assert.isDefined(graph)
    const document = Schemastery.toJsonSchema(graph!)
    assert.deepStrictEqual(Schemastery.keysOf(document), ['rules'])
    const decode = Schema.decodeUnknownSync(schemaOf(document))
    assert.doesNotThrow(() => decode({ rules: [{ name: 'x', tool: '*', match: '', reason: '', enabled: true }] }))
    assert.throws(() => decode({ rules: [{ enabled: 'yes' }] }))
  })

  it('a union of constants is an enum and number bounds are kept', () => {
    const document = Schemastery.toJsonSchema(Schemastery.decodeGraph(presetGraph)!)
    const decode = Schema.decodeUnknownSync(schemaOf(document))
    assert.doesNotThrow(() => decode({ preset: 'moss', hue: 200 }))
    assert.throws(() => decode({ preset: 'purple' }))
    assert.throws(() => decode({ hue: 400 }))
  })

  it('a graph that is not Schemastery is no schema', () => {
    assert.isUndefined(Schemastery.decodeGraph({ type: 'object' }))
  })
})

describe('DSH profile composition', () => {
  const base = DshProfile.parseRows(`
- id: a
  name: '@dshfiles/a'
  config: { keep: 1 }
`)
  const patch = DshProfile.parseRows(`
- id: a
  disabled: true
  config: { replaced: true }
- insert:
    - id: b
      name: '@dshfiles/b'
- id: from-bundle
  disabled: true
- id: dyn
  name: '@dshfiles/dyn'
  disabled: !!js process.platform === 'win32'
`)

  it('patch rows override disabled and replace the whole config; insert adds; unknown targets are unresolved', () => {
    const start = DshProfile.applyPatch([], base)
    const composed = DshProfile.applyPatch(start.rows, patch)
    const byId = new Map(composed.rows.map(row => [row.id, row]))
    assert.deepStrictEqual(byId.get('a'), { id: 'a', name: '@dshfiles/a', disabled: true, config: { replaced: true } })
    assert.strictEqual(byId.get('b')?.disabled, false)
    assert.strictEqual(byId.get('dyn')?.disabled, 'dynamic')
    assert.deepStrictEqual(composed.unresolved, ['from-bundle'])
  })

  it('the importable config drops secret-looking keys and !!js values; keys are listed without values', () => {
    const [row] = DshProfile.parseRows(`
- id: x
  name: '@dshfiles/x'
  config:
    preset: moss
    jevSecret: hidden-value
    nested: { apiKey: hidden-too, depth: 2 }
    path: !!js process.env.HOME
`)
    assert.deepStrictEqual(DshProfile.safeConfig(row?.config), { preset: 'moss', nested: { depth: 2 } })
    assert.deepStrictEqual(DshProfile.keysOf(row?.config), ['preset', 'jevSecret', 'nested.apiKey', 'nested.depth', 'path'])
  })
})

describe('naming', () => {
  it('maps packages and tools onto plugin and operation ids', () => {
    assert.strictEqual(DshNaming.pluginIdOf('@dshfiles/ui-styles'), 'dsh-ui-styles')
    assert.strictEqual(DshNaming.operationIdOf({ packageName: '@dshfiles/ui-styles', toolName: 'theme_get' }), 'dsh-ui-styles.themeGet')
    assert.strictEqual(DshNaming.toolNameOf('dsh-ui-styles.themeGet'), 'dsh-ui-styles_themeGet')
  })

  it('infers query for read tools and mutation otherwise', () => {
    assert.strictEqual(DshNaming.kindOf({ name: 'theme_get', description: '' }), 'query')
    assert.strictEqual(DshNaming.kindOf({ name: 'policy_check', description: 'Read-only.' }), 'query')
    assert.strictEqual(DshNaming.kindOf({ name: 'theme_set', description: 'Sets the theme.' }), 'mutation')
    assert.strictEqual(DshNaming.kindOf({ name: 'whiteboard_delete', description: '' }), 'mutation')
    assert.isTrue(DshNaming.isDestructive('whiteboard_delete'))
  })
})
