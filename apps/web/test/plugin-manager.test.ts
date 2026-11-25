import { describe, expect, it } from '@effect/vitest'
import { configFields, configFromForm } from '../src/web/views/plugin-manager-body.ts'

const schema = {
  type: 'object',
  properties: {
    greeting: { type: 'string', description: 'What to say.' },
    loud: { type: 'boolean' },
    times: { type: 'integer' },
    mode: { type: 'string', enum: ['short', 'long'] },
    accounts: { type: 'array', items: { type: 'object' } },
  },
  required: ['greeting'],
  additionalProperties: false,
}

describe('plugin config form', () => {
  it('generates one field per property from the config JSON Schema: switch, select, text, number, JSON', () => {
    expect(configFields(schema).map(field => [field.key, field.kind, field.required])).toEqual([
      ['greeting', 'string', true],
      ['loud', 'boolean', false],
      ['times', 'number', false],
      ['mode', 'enum', false],
      ['accounts', 'json', false],
    ])
    expect(configFields(schema)[3]?.options).toEqual(['short', 'long'])
    expect(configFields(null)).toEqual([])
  })

  it('builds the config from the current value and the drafts; empty fields fall back to defaults; bad numbers and JSON are field errors', () => {
    const fields = configFields(schema)
    expect(configFromForm(fields, { greeting: 'hi', times: 2 }, { loud: 'true', times: '' })).toEqual({ config: { greeting: 'hi', loud: true }, errors: {} })
    expect(configFromForm(fields, null, { accounts: '[{"id":"a"}]', mode: 'long' })).toEqual({ config: { mode: 'long', accounts: [{ id: 'a' }] }, errors: {} })
    expect(configFromForm(fields, null, { times: 'x', accounts: '[' }).errors).toEqual({ times: 'Expected a number', accounts: 'Expected JSON' })
  })
})
