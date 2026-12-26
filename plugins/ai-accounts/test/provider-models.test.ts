import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { accountsAdd } from '../src/contracts.ts'
import { accountsModelsAllowed } from '../src/panel-contracts.ts'
import { providerModelRows } from '../src/provider-models.ts'
import { accountsKernel } from './harness.ts'

/**
 * One provider's allowed models, as the Accounts page's row reads them: what a person set, what that provider's CLI
 * answers, and what the list leaves out. The list is the provider's own setting, so an account added after the start
 * follows it with nothing to do (`plans/work/provider-models.md`).
 */

/** The two ids the list names, and one it leaves out. */
const allowed = ['claude-opus-5-6', 'claude-haiku-5-5'] as const

describe('one list per provider, drawn as rows', () => {
  it('a list names its ids first, in their order, then what the CLI offers and the list leaves out', () => {
    const rows = providerModelRows({
      list: [allowed[1], allowed[0]],
      catalog: { ids: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'], aliases: undefined },
    })

    assert.deepStrictEqual(
      [...rows].map(row => [row.id, row.allowed, row.offered]),
      [
        ['claude-haiku-5-5', true, true],
        ['claude-opus-5-6', true, true],
        ['claude-sonnet-5-6', false, true],
        ['claude-fable-5-2', false, true],
      ],
    )
  })

  it('a list names an id its CLI no longer lists: allowed, and said not offered rather than dropped', () => {
    const rows = providerModelRows({ list: ['claude-sonnet-4-5'], catalog: { ids: ['claude-opus-5-6'], aliases: undefined } })

    assert.deepStrictEqual(
      [...rows].map(row => [row.id, row.allowed, row.offered]),
      [
        ['claude-sonnet-4-5', true, false],
        ['claude-opus-5-6', false, true],
      ],
    )
  })

  it('nobody set a list: every model is allowed, including the ones this build never heard of', () => {
    const rows = providerModelRows({ list: null, catalog: { ids: ['claude-opus-5-6', 'claude-opus-5-7'], aliases: undefined } })

    assert.deepStrictEqual([...rows].map(row => row.allowed), [true, true])
  })

  it('an alias row says the id it resolves to, so an alias is never mistaken for a model of its own', () => {
    const rows = providerModelRows({
      list: ['claude-opus-5-6'],
      catalog: { ids: ['opus', 'claude-opus-5-6'], aliases: { opus: 'claude-opus-5-6' } },
    })

    assert.deepStrictEqual([...rows].map(row => [row.id, row.aliasOf]), [
      ['claude-opus-5-6', null],
      ['opus', 'claude-opus-5-6'],
    ])
  })

  it.live(
    'answers for a provider: the accounts it covers, the counts, and where it bites',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* accountsKernel({
          accounts: { cli: { claude: { binary: '/nonexistent/claude', only: allowed } }, probeOnSelect: false },
        })
        const before = yield* kernel.invoke(accountsModelsAllowed, { kind: 'claude' })
        assert.deepStrictEqual(before.accounts, [], 'no account, and the list still answers')
        assert.deepStrictEqual(before.list, allowed)
        assert.strictEqual(before.enforcedBy, 'claude-profile', 'Claude Code carries the list in its own profile')
        assert.isAbove(before.counts.offered, 1, 'the ids this build keeps for Claude answer before any read')
        assert.strictEqual(before.counts.allowed, 2)
        assert.isAbove(before.counts.notAllowed, 0, 'the ids it offers and the list leaves out are the ones to decide about')
        assert.isTrue(
          [...before.models].every(model => model.allowed === (allowed as ReadonlyArray<string>).includes(model.id)),
          'every row says what the list says',
        )
      }),
    20_000,
  )

  it.live(
    'an account added after the start is covered, and one whose Claude profile lacks the list is counted',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* accountsKernel({
          accounts: { cli: { claude: { binary: '/nonexistent/claude', only: allowed } }, probeOnSelect: false },
        })
        const first = yield* kernel.invoke(accountsAdd, { id: 'claude-1', kind: 'claude' })
        const second = yield* kernel.invoke(accountsAdd, { id: 'claude-2', kind: 'claude' })
        assert.strictEqual(first.kind, 'claude')
        assert.strictEqual(second.kind, 'claude')

        const answer = yield* kernel.invoke(accountsModelsAllowed, { kind: 'claude' })
        assert.deepStrictEqual([...answer.accounts], ['claude-1', 'claude-2'], 'both accounts follow one list')
        assert.strictEqual(answer.counts.accounts, 2)
        assert.strictEqual(answer.outOfSync, 2, 'accounts.add writes no profile yet: both wait for their first turn')
      }),
    20_000,
  )

  it.live(
    'a provider with no list of its own, and an API key which has none at all',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* accountsKernel({ accounts: { probeOnSelect: false } })
        const codex = yield* kernel.invoke(accountsModelsAllowed, { kind: 'codex' })
        assert.isNull(codex.list, 'nobody set a list: every model, including the ones Codex ships later')
        assert.strictEqual(codex.enforcedBy, 'app', 'Codex documents no allow-list file, so the list bites here only')
        assert.strictEqual(codex.outOfSync, 0)
        assert.isTrue([...codex.models].every(model => model.allowed))

        const refused = yield* kernel.invoke(accountsModelsAllowed, { kind: 'api' }).pipe(Effect.flip)
        assert.strictEqual(refused._tag, 'InvalidAccount')
        assert.include(refused.hint, 'accounts.update', 'a dead end names the step that works instead')
      }),
    20_000,
  )
})
