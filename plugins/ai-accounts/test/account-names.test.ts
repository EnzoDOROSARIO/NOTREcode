import { assert, describe, it } from '@effect/vitest'
import { AccountNames } from '../src/account-names.ts'

/**
 * Owner round 37: the setup accounts step named accounts by their profile note ("DSH account claude_work; Claude Code's
 * own login, adopted with `notre accounts adopt`") and by DSH's route slugs (`claude_work_c956f3cb…`). A row reads as a
 * name a person gave or would give.
 */
describe('AccountNames', () => {
  it('names an account from its id: the provider, then what tells it apart, without a route hash', () => {
    assert.strictEqual(AccountNames.fromId({ kind: 'claude', id: 'claude-work', provider: null }), 'Claude work')
    assert.strictEqual(AccountNames.fromId({ kind: 'codex', id: 'codex-alex2', provider: null }), 'Codex alex2')
    assert.strictEqual(AccountNames.fromId({ kind: 'copilot', id: 'copilot', provider: null }), 'Copilot')
    assert.strictEqual(AccountNames.fromId({ kind: 'claude', id: 'claude_work_c956f3cb410d4f93a9ea563e5c29c236', provider: null }), 'Claude work')
    assert.strictEqual(AccountNames.fromId({ kind: 'api', id: 'mistral_work_858bd4df88114fc0810d1586724df7e6', provider: 'mistral' }), 'Mistral work')
    assert.strictEqual(AccountNames.fromId({ kind: 'api', id: 'opencode-go_mathias', provider: 'opencode-go' }), 'OpenCode Go mathias')
  })

  it('keeps a name a person gave, and replaces one that is a sentence about the account', () => {
    const account = (displayName: string) => ({ kind: 'claude' as const, id: 'claude-work', provider: null, displayName })
    assert.strictEqual(AccountNames.readable(account('Claude V')), 'Claude V')
    assert.strictEqual(AccountNames.readable(account('Claude (existing login)')), 'Claude (existing login)')
    assert.strictEqual(AccountNames.readable(account("DSH account claude_work; Claude Code's own login, adopted with `notre accounts adopt`")), 'Claude work')
    assert.strictEqual(AccountNames.readable(account('Codex CLI profile, adopted with `notre accounts adopt`')), 'Claude work')
  })

  it('names what an account is by its product, never "API key" for a provider it knows (owner round 51)', () => {
    assert.strictEqual(AccountNames.product({ kind: 'api', provider: 'opencode-go' }), 'OpenCode Go')
    assert.strictEqual(AccountNames.product({ kind: 'api', provider: 'mistral' }), 'Mistral')
    assert.strictEqual(AccountNames.product({ kind: 'claude', provider: null }), 'Claude')
    assert.strictEqual(AccountNames.product({ kind: 'opencode', provider: null }), 'OpenCode')
    assert.strictEqual(AccountNames.product({ kind: 'api', provider: 'acme-llm' }), 'Acme llm API key')
    assert.strictEqual(AccountNames.product({ kind: 'api', provider: null }), 'API key')
  })

  it('names a provider the way its maker does', () => {
    assert.strictEqual(AccountNames.provider({ kind: 'api', provider: 'opencode-go' }), 'OpenCode Go')
    assert.strictEqual(AccountNames.provider({ kind: 'api', provider: 'commandcode' }), 'Command Code')
    assert.strictEqual(AccountNames.provider({ kind: 'claude', provider: null }), 'Claude')
    assert.strictEqual(AccountNames.provider({ kind: 'api', provider: 'some-new-one' }), 'Some new one')
  })
})
