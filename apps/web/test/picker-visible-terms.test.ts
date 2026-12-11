import { assert, describe, it } from '@effect/vitest'
import { Picker } from '../src/web/views/picker.ts'

const account = { id: 'key-1', name: 'Team Research', kind: 'api', provider: 'deepseek', left: 50, unavailable: '', reset: null }
const catalog = {
  agents: [],
  models: [
    { id: 'deepseek/flash', provider: 'deepseek', available: true, price: null },
    { id: 'deepseek/pro', provider: 'deepseek', available: true, price: null },
    { id: 'anthropic/claude', provider: 'anthropic', available: false, price: null },
  ],
  accounts: [account],
}
const keys = (query: string) => Picker.rows({ ...catalog, query }).map(row => row.key)

describe('picker search over visible route facts', () => {
  it('finds a model and an account in the same query, ignoring case and whitespace', () => {
    assert.deepStrictEqual(keys('  TEAM \t Flash '), ['model:deepseek/flash'])
    assert.deepStrictEqual(keys('team pro other'), [])
  })

  it('matches on a provider or full account alias and keeps stable row order', () => {
    assert.deepStrictEqual(keys('research deepseek'), ['model:deepseek/flash', 'model:deepseek/pro'])
  })

  it('does not offer an unserved provider without an account', () => {
    assert.deepStrictEqual(keys('anthropic/claude'), [])
  })
})
