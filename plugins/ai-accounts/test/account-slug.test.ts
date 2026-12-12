import { assert, describe, it } from '@effect/vitest'
import { AccountSlug } from '../src/account-slug.ts'
import type { AccountKind } from '../src/contracts.ts'

/**
 * The default account id (`<provider>-<label slug>`): what an account is called when nobody typed an id, from the DSH
 * import, `accounts.add` and the id migration. Pure, so every shape a display name comes in is pinned here without a
 * store or a CLI.
 */
describe('account id slug', () => {
  const claude = { kind: 'claude' as const, provider: null }
  const copilot = { kind: 'copilot' as const, provider: null }

  /** The id a row gets: the label its display name or source gives, through the one slug rule. */
  const slugOf = (options: {
    readonly displayName: string | null
    readonly source?: string
    readonly account: { readonly kind: AccountKind; readonly provider: string | null }
  }) =>
    AccountSlug.of({
      provider: AccountSlug.providerOf(options.account),
      label: AccountSlug.labelOf({ displayName: options.displayName, source: options.source, account: options.account }),
    })

  it('names an account for its provider and the label after it', () => {
    assert.strictEqual(AccountSlug.of({ provider: 'claude', label: 'a' }), 'claude-a')
    assert.strictEqual(AccountSlug.of({ provider: 'claude', label: 'Claude R' }), 'claude-claude-r', 'the label is already bare here')
    assert.strictEqual(AccountSlug.of({ provider: 'claude', label: undefined }), 'claude', 'no label leaves the provider alone')
  })

  it('takes the label from the display name without the provider’s own words', () => {
    assert.strictEqual(slugOf({ displayName: 'Claude A', source: 'claude_work_51c00034cc344e32b40449e27f2be4d9', account: claude }), 'claude-a')
    assert.strictEqual(slugOf({ displayName: 'Claude LM', source: 'claude_work_51c0', account: claude }), 'claude-lm')
    assert.strictEqual(slugOf({ displayName: 'ClaudeWork', source: 'claude_work', account: claude }), 'claude-work')
    assert.strictEqual(slugOf({ displayName: 'CodexEmiAlex', source: 'codex-emialex', account: { kind: 'codex', provider: null } }), 'codex-emialex')
    assert.strictEqual(slugOf({ displayName: 'Claude (existing login)', source: 'claude-default', account: claude }), 'claude-existing-login')
    assert.strictEqual(slugOf({ displayName: 'GitHub Copilot 1', source: 'github-copilot_work', account: copilot }), 'copilot-1')
    assert.strictEqual(slugOf({ displayName: 'Vibe CLI 1', source: 'vibe_work', account: { kind: 'vibe', provider: null } }), 'vibe-cli-1')
    assert.strictEqual(
      slugOf({ displayName: 'OpenCode Go Mathias', source: 'opencode-go_mathias', account: { kind: 'api', provider: 'opencode-go' } }),
      'opencode-go-mathias',
    )
    assert.strictEqual(
      slugOf({ displayName: 'Command Code 1', source: 'commandcode_work', account: { kind: 'api', provider: 'commandcode' } }),
      'commandcode-1',
    )
  })

  it('falls back to the source id when the display name is a sentence about the account or names nothing', () => {
    assert.strictEqual(
      slugOf({
        displayName: 'DSH account claude_work; Claude Code’s own login, adopted with `notre accounts adopt`',
        source: 'claude-work',
        account: claude,
      }),
      'claude-work',
    )
    assert.strictEqual(
      slugOf({ displayName: null, source: 'claude_work_c956f3cb410d4f93a9ea563e5c29c236', account: claude }),
      'claude-work',
      'the route hash is dropped',
    )
    assert.strictEqual(slugOf({ displayName: '', source: 'codex-alex2', account: { kind: 'codex', provider: null } }), 'codex-alex2')
    assert.strictEqual(slugOf({ displayName: '   ', source: 'codex-work', account: { kind: 'codex', provider: null } }), 'codex-work')
  })

  it('suffixes a taken id, so a name collision never fails a create or an import', () => {
    assert.strictEqual(AccountSlug.unique('claude-a', new Set()), 'claude-a')
    assert.strictEqual(AccountSlug.unique('claude-a', new Set(['claude-a'])), 'claude-a-1')
    assert.strictEqual(AccountSlug.unique('claude-a', new Set(['claude-a', 'claude-a-1'])), 'claude-a-2')
  })

  it('keeps an API-key account on its models provider', () => {
    assert.strictEqual(AccountSlug.providerOf({ kind: 'api', provider: 'opencode-go' }), 'opencode-go')
    assert.strictEqual(AccountSlug.providerOf(claude), 'claude')
    assert.strictEqual(AccountSlug.providerOf(copilot), 'copilot')
  })
})
