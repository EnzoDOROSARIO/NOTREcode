// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { QuotaCard, type QuotaChip } from '../src/ui/status.ts'

/**
 * The status bar's account card, as DSH's (owner round 18, r18-img10): the plan badge, each window's bar with what is
 * left and when it resets, extra usage, when it was read, the rules that hold it with a way to configure them, and a ⋯
 * menu where the Enable switch used to sit.
 */

const hour = 3_600_000
const now = 1_765_000_000_000

const chip = (over: Partial<QuotaChip> = {}): QuotaChip => ({
  id: 'claude-work',
  name: 'ClaudeWork',
  kind: 'claude',
  provider: null,
  plan: 'team',
  windows: [
    { id: 'five_hour', label: 'Session', kind: 'session', usedPercent: 29, resetsAt: now + 2 * hour, windowMinutes: 300 },
    { id: 'seven_day', label: 'Weekly', kind: 'weekly', usedPercent: 40, resetsAt: now + 100 * hour, windowMinutes: 10_080 },
  ],
  extra: null,
  working: 0,
  enabled: true,
  exhausted: false,
  signedOut: false,
  reason: null,
  checkedAt: now - 60_000,
  inUse: false,
  chosen: false,
  rules: [{ words: 'Keeps 10% of Weekly until Mon, Dec 8, 09:00', exhausted: false }],
  ...over,
})

const Message = UiSchema.TaggedEnum({ Menu: { account: Schema.String }, Budgets: { account: Schema.String } })
const Def = Html.component({ name: 'CardHost', model: Schema.Struct({ menu: Schema.String, budgets: Schema.String }), message: Message })

const host = (shown: QuotaChip) =>
  Def.make({
    init: $ => $.set({ menu: '', budgets: '' }),
    update: {
      Menu: ($, { account }) => $.evolve({ menu: account }),
      Budgets: ($, { account }) => $.evolve({ budgets: account }),
    },
    view: (h, model) =>
      h.div.children(
        QuotaCard.card(h, {
          chip: shown,
          now,
          onMenu: () => Message.Menu({ account: shown.id }),
          onBudgets: Message.Budgets({ account: shown.id }),
        }),
        h.output.attr('data-menu-for', model.menu).attr('data-budgets-for', model.budgets),
      ),
  })

describe('the account card', () => {
  it.effect('scene: the plan badge, each window with what is left and its reset, and when it was read', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host(chip()), {})
      s.expect(Locator.attr('data-part', 'account-plan'))
        .toHaveText('Team')
        .expect(Locator.attr('data-account-window', 'five_hour'))
        .toHaveText(/Session.*71% left.*Resets in 2h/)
        .expect(Locator.attr('data-account-window', 'seven_day'))
        .toHaveText(/Weekly.*60% left/)
        .expect(Locator.attr('data-part', 'account-updated'))
        .toHaveText(/Updated 1m ago/)
    }),
  )

  it.effect('scene: the Enable switch is gone from the card; its ⋯ menu carries it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host(chip()), {})
      s.expect(Locator.attr('data-account-enable', 'claude-work'))
        .toBeAbsent()
        .click(Locator.attr('data-account-card-menu', 'claude-work'))
        .expect(Locator.attr('data-menu-for', 'claude-work'))
        .toExist()
    }),
  )

  it.effect('scene: the rules that hold the account read as sentences, and Budgets opens their settings', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host(chip()), {})
      s.expect(Locator.attr('data-part', 'account-rules'))
        .toHaveText(/Keeps 10% of Weekly until Mon, Dec 8, 09:00/)
        .click(Locator.attr('data-part', 'account-budgets'))
        .expect(Locator.attr('data-budgets-for', 'claude-work'))
        .toExist()
    }),
  )

  it.effect('scene: a share rule reads what it used, and a spent one is marked for the danger ink', () =>
    Effect.gen(function* () {
      const rules = [
        { words: '20% of Weekly until Sat, Dec 13, 23:00 · 6% used', exhausted: false },
        { words: '20% of Session over 2 windows · 21% used', exhausted: true },
      ]
      const s = yield* HtmlScene.make(host(chip({ rules })), {})
      s.expect(Locator.attr('data-part', 'account-rules'))
        .toHaveText(/20% of Weekly until Sat, Dec 13, 23:00 · 6% used/)
        .expect(Locator.attr('data-rule', 'exhausted'))
        .toHaveText('20% of Session over 2 windows · 21% used')
    }),
  )
})
