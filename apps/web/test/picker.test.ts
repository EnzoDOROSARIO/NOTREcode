import { assert, describe, it } from '@effect/vitest'
import { Picker } from '../src/web/views/picker.ts'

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
  agents: [agent('default'), agent('reviewer', null)],
  models: [model('scripted/default', true), model('scripted/alt', true), model('anthropic/claude', false)],
}

describe('model picker rows', () => {
  it('lists agents before models, and filters both fuzzily', () => {
    const all = Picker.rows({ ...catalog, query: '' })
    assert.deepStrictEqual(
      all.map(row => row.key),
      ['agent:default', 'agent:reviewer', 'model:scripted/default', 'model:scripted/alt', 'model:anthropic/claude'],
    )
    const filtered = Picker.rows({ ...catalog, query: 'alt' })
    assert.deepStrictEqual(
      filtered.map(row => row.key),
      ['model:scripted/alt'],
    )
    const fuzzy = Picker.rows({ ...catalog, query: 'review' })
    assert.deepStrictEqual(
      fuzzy.map(row => row.key),
      ['agent:reviewer'],
    )
  })

  it('wraps the highlight through available rows only', () => {
    const rows = Picker.rows({ ...catalog, query: '' })
    assert.strictEqual(Picker.nextKey(rows, '', 1), 'agent:default')
    assert.strictEqual(Picker.nextKey(rows, 'agent:default', 1), 'agent:reviewer')
    assert.strictEqual(Picker.nextKey(rows, 'agent:reviewer', 1), 'model:scripted/default')
    assert.strictEqual(Picker.nextKey(rows, 'model:scripted/alt', 1), 'agent:default')
    assert.strictEqual(Picker.nextKey(rows, 'model:scripted/default', -1), 'agent:reviewer')
    assert.notStrictEqual(Picker.nextKey(rows, 'model:scripted/alt', 1), 'model:anthropic/claude')
  })

  it('an agent row keeps the agent model, a model row keeps the agent', () => {
    const rows = Picker.rows({ ...catalog, query: '' })
    const agentRow = rows.find(row => row.key === 'agent:reviewer')
    const modelRow = rows.find(row => row.key === 'model:scripted/alt')
    assert(agentRow !== undefined && modelRow !== undefined)
    assert.deepStrictEqual(Picker.choiceOfRow(agentRow, 'default'), { agentId: 'reviewer', model: '' })
    assert.deepStrictEqual(Picker.choiceOfRow(modelRow, 'reviewer'), { agentId: 'reviewer', model: 'scripted/alt' })
  })
})
