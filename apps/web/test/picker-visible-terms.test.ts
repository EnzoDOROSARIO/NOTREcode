import { assert, describe, it } from '@effect/vitest'
import { Picker } from '../src/web/views/picker.ts'

/**
 * The picker's search reads what a row shows: its label and its description, as the panel draws them
 * (`picker-component.ts`: `row.label` then `row.description`). A person who reads "reviewer / scripted/alt" on one
 * row types both words; a person who reads "no account" next to a model types that too.
 */

const agent = (id: string, model: string | null = 'scripted/default') => ({
  id,
  description: `${id} agent`,
  model,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit' as const,
  maxSteps: 50,
  isDefault: id === 'default',
})

const model = (id: string, available: boolean) => ({ id, provider: id.slice(0, id.indexOf('/')), available, price: null })

const catalog = {
  agents: [agent('default'), agent('reviewer', 'scripted/alt')],
  models: [model('scripted/default', true), model('scripted/alt', true), model('anthropic/claude', false)],
}

const keys = (query: string) => Picker.rows({ ...catalog, query }).map(row => row.key)

describe('picker search over the words a row shows', () => {
  it('matches an agent by its name together with the model it displays', () => {
    assert.deepStrictEqual(keys('reviewer scripted/alt'), ['agent:reviewer'])
  })

  it('matches an unavailable model by its id and the "no account" it displays', () => {
    assert.deepStrictEqual(keys('anthropic/claude no account'), ['model:anthropic/claude'])
  })

  it('keeps list order and stable keys when several rows match, agents first', () => {
    const matched = keys('scripted/alt')
    assert.deepStrictEqual(matched, ['agent:reviewer', 'model:scripted/alt'])
    assert.deepStrictEqual(
      Picker.rows({ ...catalog, query: 'scripted/alt' }).map(row => row.kind),
      ['agent', 'model'],
    )
  })

  it('ignores case and extra whitespace, and needs every term somewhere on the row', () => {
    assert.deepStrictEqual(keys('  REVIEWER \t Scripted/Alt  '), ['agent:reviewer'])
    assert.deepStrictEqual(keys('reviewer no account'), [])
    assert.deepStrictEqual(keys('no account'), ['model:anthropic/claude'])
  })

  it('skips an unavailable row the query found when the arrows move', () => {
    const rows = Picker.rows({ ...catalog, query: 'no account' })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      ['model:anthropic/claude'],
    )
    assert.strictEqual(
      rows.every(row => !row.available),
      true,
    )
    assert.strictEqual(Picker.nextKey(rows, '', 1), '')
    const all = Picker.rows({ ...catalog, query: '' })
    assert.strictEqual(Picker.nextKey(all, 'model:scripted/alt', 1), 'agent:default')
  })

  it('searches only what the row shows, not the agent fields behind it', () => {
    // `agent('reviewer')` carries a description of "reviewer agent" and an approval mode of "inherit"; the row draws
    // neither, so neither is searchable.
    assert.deepStrictEqual(keys('reviewer agent'), [])
    assert.deepStrictEqual(keys('inherit'), [])
  })
})
