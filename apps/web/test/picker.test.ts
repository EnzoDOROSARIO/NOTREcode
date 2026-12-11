import { assert, describe, it } from '@effect/vitest'
import { Picker, pickerClosed, pickerInitial, pickerOpened, type PickerAccount } from '../src/web/views/picker.ts'

const native = { id: 'scripted/alt', provider: 'scripted', available: true, price: null }
const agent = {
  id: 'reviewer',
  description: 'Review changes',
  model: native.id,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit' as const,
  maxSteps: 30,
  isDefault: true,
}
const cli = {
  ...agent,
  id: 'codex',
  model: null,
  external: true,
  modelChoices: [{ id: 'gpt-6', source: 'discovered' as const, accounts: ['spent', 'work', 'personal'], available: true }],
}
const work: PickerAccount = { id: 'work', name: 'Work Codex', kind: 'codex', provider: null, left: 88, reset: null, unavailable: '' }
const spent = { ...work, id: 'spent', name: 'Reserve Codex', left: 0, reset: 1_850_000_000_000, unavailable: 'Spent' }
const personal = { ...work, id: 'personal', name: 'Personal Codex', left: 17 }
const catalog = { agents: [agent, cli], models: [native], accounts: [spent, work, personal], query: '' }

const groups = () => Picker.groups(Picker.rows(catalog))

describe('model picker rows', () => {
  it('lists each model once under its provider or CLI, with every account that can pay, and never offers agent profiles', () => {
    assert.deepStrictEqual(
      groups().map(group => [group.title, group.rows.map(row => [row.key, row.available, row.accounts.map(account => account.id)])]),
      [
        ['codex', [['choice:codex:gpt-6', true, ['spent', 'work', 'personal']]]],
        ['scripted', [['model:scripted/alt', true, []]]],
      ],
    )
  })

  it('runs on the thread’s own account when it is pickable, else the usable account with the most left', () => {
    const row = Picker.rows(catalog).find(each => each.agentId === 'codex')
    assert(row !== undefined)
    assert.strictEqual(Picker.accountFor(row, '')?.id, 'work', '88% beats 17%, and the spent one is never the default')
    assert.strictEqual(Picker.accountFor(row, 'personal')?.id, 'personal')
    assert.strictEqual(Picker.accountFor(row, 'spent')?.id, 'spent', 'a spent account the person picked stays picked')
    // Council r3 (Opus): searching "personal" left every row on Work. The row shows the account a search names, a spent
    // one included (a pick of it still asks first); a signed-out one cannot run and is not shown as the payer.
    assert.strictEqual(Picker.shownAccount(row, '', 'reserve')?.id, 'spent')
    assert.strictEqual(Picker.shownAccount(row, '', 'personal')?.id, 'personal')
    assert.strictEqual(Picker.shownAccount(row, '', '')?.id, 'work')
    const signedOut = { ...personal, unavailable: 'Signed out' }
    assert.strictEqual(Picker.shownAccount({ ...row, accounts: [work, signedOut] }, '', 'personal')?.id, 'work')
    const unknown = { ...work, id: 'key', left: null }
    assert.strictEqual(Picker.accountFor({ ...row, accounts: [unknown, personal] }, '')?.id, 'personal', 'a measured reading before an unknown one')
  })

  it('carries the named account and a qualified CLI model; a native model keeps a native agent', () => {
    const rows = Picker.rows(catalog)
    const cliRow = rows.find(row => row.agentId === 'codex')
    const scripted = rows.find(row => row.model === native.id)
    assert(cliRow !== undefined && scripted !== undefined)
    const base = { currentAgent: 'reviewer', selectedAccount: '', query: '', agents: catalog.agents }
    assert.deepStrictEqual(Picker.choiceOf({ ...base, row: cliRow, account: 'personal' }), {
      agentId: 'codex',
      model: 'codex/gpt-6',
      account: 'personal',
      accountName: 'Personal Codex',
    })
    assert.strictEqual(Picker.choiceOf({ ...base, row: cliRow, account: undefined }).account, 'work')
    assert.strictEqual(
      Picker.choiceOf({ ...base, row: cliRow, account: undefined, query: 'personal' }).account,
      'personal',
      'a search naming an account picks it',
    )
    assert.strictEqual(
      Picker.choiceOf({ ...base, row: cliRow, account: undefined, query: 'reserve' }).account,
      'work',
      'a searched spent account is never picked without its confirm',
    )
    assert.strictEqual(Picker.choiceOf({ ...base, row: scripted, account: undefined, currentAgent: 'codex' }).agentId, 'reviewer')
  })

  it('finds a model by an account name, and wraps the highlight through pickable rows', () => {
    assert.deepStrictEqual(
      Picker.rows({ ...catalog, query: 'personal' }).map(row => row.key),
      ['choice:codex:gpt-6'],
    )
    const rows = groups().flatMap(group => group.rows)
    assert.strictEqual(Picker.nextKey(rows, '', 1), 'choice:codex:gpt-6')
    assert.strictEqual(Picker.nextKey(rows, 'choice:codex:gpt-6', 1), 'model:scripted/alt')
    assert.strictEqual(Picker.nextKey(rows, 'model:scripted/alt', 1), 'choice:codex:gpt-6')
  })

  it('offers List models… for a CLI nobody read, never a "default model" row, and nothing for a CLI with no account', () => {
    const unread = { ...cli, id: 'claude-code', modelChoices: [], modelCatalog: { state: 'unread' as const, detail: 'not read yet' } }
    const noAccount = { ...cli, id: 'vibe', modelChoices: [], modelCatalog: { state: 'unavailable' as const, detail: 'Add an account' } }
    const rows = Picker.rows({ ...catalog, agents: [agent, unread, noAccount] })
    assert.deepStrictEqual(
      rows.filter(row => row.agentId !== '').map(row => [row.key, row.label, row.listModels]),
      [['list:claude-code', 'List models…', true]],
    )
  })

  it('keeps a CLI model pickable when the accounts list could not be read', () => {
    const rows = Picker.rows({ ...catalog, accounts: [] })
    assert.deepStrictEqual(
      rows.filter(row => row.agentId === 'codex').map(row => [row.key, row.available]),
      [['choice:codex:gpt-6', true]],
    )
  })

  it('reopens with its cached data and a fresh query', () => {
    const read = { ...pickerOpened(pickerInitial), ...catalog, loading: false, query: 'alt', active: 'model:scripted/alt' }
    const reopened = pickerOpened(pickerClosed(read))
    assert.deepInclude(reopened, { open: true, loading: true, query: '', active: '' })
    assert.deepStrictEqual(Picker.rows(reopened), Picker.rows(catalog))
  })
})
