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

/** An agent a CLI runs, with the exact ids its own catalog offers (two profiles, one of them signed out). */
const cliAgent = {
  ...agent('claude-code', null),
  external: true,
  modelChoices: [
    { id: 'claude-opus-4-1', source: 'discovered' as const, accounts: ['claude-1'], available: true },
    { id: 'claude-sonnet-4-5', source: 'configured' as const, accounts: ['claude-1', 'claude-2'], available: false },
  ],
  modelCatalog: { state: 'discovered' as const, detail: "2 model(s) from the CLI's own catalog" },
}

const withCli = {
  agents: [...catalog.agents, cliAgent],
  models: catalog.models,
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

  it('a CLI model row is a pair: it keys on its agent and id, and the pick keeps the runtime that listed it', () => {
    const rows = Picker.rows({ ...withCli, query: '' })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      [
        'agent:default',
        'agent:reviewer',
        'agent:claude-code',
        'choice:claude-code:claude-opus-4-1',
        'choice:claude-code:claude-sonnet-4-5',
        'model:scripted/default',
        'model:scripted/alt',
        'model:anthropic/claude',
      ],
    )
    const opus = rows.find(row => row.key === 'choice:claude-code:claude-opus-4-1')
    assert(opus !== undefined)
    assert.match(opus.description, /claude-code · from the CLI/)
    // The same id under a different agent is another row: a model id alone never names a runtime.
    const sonnet = rows.find(row => row.key === 'choice:claude-code:claude-sonnet-4-5')
    assert(sonnet !== undefined)
    assert.match(sonnet.description, /configured · no account/)
    assert.isFalse(sonnet.available, 'a model no usable account lists cannot be picked')
    // The pair travels together, whatever agent the thread runs.
    assert.deepStrictEqual(Picker.choiceOfRow(opus, 'default'), { agentId: 'claude-code', model: 'claude-opus-4-1' })
    assert.deepStrictEqual(Picker.choiceOfRow(sonnet, 'reviewer'), { agentId: 'claude-code', model: 'claude-sonnet-4-5' })
    // A native model row still keeps the agent the thread runs with.
    const native = rows.find(row => row.key === 'model:scripted/alt')
    assert(native !== undefined)
    assert.deepStrictEqual(Picker.choiceOfRow(native, 'reviewer'), { agentId: 'reviewer', model: 'scripted/alt' })
    // Searching names the pair: the agent and the id are both in the row's words.
    assert.deepStrictEqual(
      Picker.rows({ ...withCli, query: 'claude-code opus' }).map(row => row.key),
      ['choice:claude-code:claude-opus-4-1'],
    )
  })
})
