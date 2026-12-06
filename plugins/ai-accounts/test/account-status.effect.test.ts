// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { AccountStatusMessage, AccountStatusNoDeps, LoadAccounts, LoadRules, RefreshAccounts, type QuotaChip } from '../src/ui/status.ts'

/**
 * The status bar's account chips and their cards. A reading that nobody refreshes goes stale (owner round 35: Codex
 * read "limit reached · updated 6d ago" while it had quota), so the bar asks `accounts.refresh` — which re-reads only
 * stale accounts and spends no tokens — when it mounts and when the cards open, and draws what the list says meanwhile.
 */

const hour = 3_600_000
const now = 1_765_000_000_000

const chip = (over: Partial<QuotaChip> = {}): QuotaChip => ({
  id: 'codex-default',
  name: 'Codex (existing login)',
  kind: 'codex',
  provider: null,
  plan: 'plus',
  windows: [
    { id: 'primary', label: 'Session', kind: 'session', usedPercent: 100, resetsAt: now - 149 * hour, windowMinutes: 300 },
    { id: 'secondary', label: 'Weekly', kind: 'weekly', usedPercent: 47, resetsAt: now - hour, windowMinutes: 10_080 },
  ],
  extra: null,
  working: 0,
  enabled: true,
  exhausted: false,
  signedOut: false,
  reason: null,
  checkedAt: now - 151 * hour,
  inUse: false,
  chosen: false,
  rules: [],
  ...over,
})

const loaded = (chips: ReadonlyArray<QuotaChip>) =>
  AccountStatusMessage.Loaded({ chips, now, thread: '', prefs: { order: [], pinned: [], hidden: [], shortNames: true } })

const mounted = () =>
  Effect.map(HtmlScene.make(AccountStatusNoDeps, {}), s =>
    s.resolve(LoadAccounts, loaded([chip()])).resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] })),
  )

describe('the status bar account chips', () => {
  it.effect('scene: mounting asks accounts.refresh for the stale readings, and the chips draw the list meanwhile', () =>
    Effect.gen(function* () {
      const s = yield* mounted()
      s.expectHas(RefreshAccounts.make())
        .expect(Locator.attr('data-account-chip', 'codex-default'))
        .toExist()
        .resolve(
          RefreshAccounts,
          loaded([chip({ windows: [{ id: 'primary', label: 'Session', kind: 'session', usedPercent: 12, resetsAt: now + hour, windowMinutes: 300 }] })]),
        )
        .expect(Locator.attr('data-part', 'account-words'))
        .toHaveText('88%')
    }),
  )

  it.effect('scene: a reading whose windows all reset since reads "–", never "limit"', () =>
    Effect.gen(function* () {
      const s = yield* mounted()
      s.resolve(RefreshAccounts, loaded([chip()]))
        .expect(Locator.attr('data-part', 'account-words'))
        .toHaveText('–')
        .expect(Locator.attr('data-account-chip', 'codex-default'))
        .toHaveAttribute('data-tone', 'ok')
    }),
  )

  it.effect('scene: opening the cards re-reads stale accounts; a card with reset windows shows no limit badge', () =>
    Effect.gen(function* () {
      const s = yield* mounted()
      s.resolve(RefreshAccounts, loaded([chip()]))
        .click(Locator.attr('data-account-chip', 'codex-default'))
        .expectHas(RefreshAccounts.make())
        .resolve(RefreshAccounts, loaded([chip()]))
        .resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] }))
        .expect(Locator.attr('data-part', 'account-limit'))
        .toBeAbsent()
        .expect(Locator.attr('data-account-window', 'primary'))
        .toHaveText(/Session.*Reset/)
    }),
  )
})
