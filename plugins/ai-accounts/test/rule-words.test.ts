import { assert, describe, it } from '@effect/vitest'
import { RuleWords } from '../src/ui/rule-words.ts'

/** The budget rules on an account, read as sentences: the card and the panel say them the same way. */

const at = (millis: number) => new Date(millis).toISOString().slice(11, 16)
const r1 = 4_102_444_800_000
const status = (input: {
  readonly spent: number
  readonly state?: string
  readonly until?: number | null
  readonly windows?: { readonly seen: number; readonly of: number } | null
}) => ({
  id: 'rule',
  spent: input.spent,
  state: input.state ?? 'ok',
  until: input.until ?? null,
  windows: input.windows ?? null,
})

describe('ruleWords', () => {
  const cases = [
    {
      name: 'a kept share of a window until a moment',
      rule: { id: 'rule', metric: 'quotaPercent', limit: 90, account: 'cc-a', quotaWindow: 'weekly', until: r1 },
      status: undefined,
      words: 'Keeps 10% of Weekly until 00:00',
    },
    {
      name: 'a share over a period with what it used',
      rule: { id: 'rule', metric: 'quotaShare', limit: 20, account: 'cc-a', quotaWindow: 'seven_day', from: 1_000_000, until: r1 + 23 * 3_600_000 },
      status: status({ spent: 6, until: r1 + 23 * 3_600_000 }),
      words: '20% of Weekly until 23:00 · 6% used',
    },
    {
      name: 'a share nobody read a quota for yet',
      rule: { id: 'rule', metric: 'quotaShare', limit: 20, account: 'cc-a', quotaWindow: 'weekly', from: 1_000_000 },
      status: status({ spent: 0, state: 'unknown' }),
      words: '20% of Weekly · usage unknown',
    },
    {
      name: 'a whole window for a count of windows, its end known',
      rule: { id: 'rule', metric: 'quotaPercent', limit: 100, account: 'cc-a', quotaWindow: 'session', from: 1_000_000, windows: 2 },
      status: status({ spent: 40, until: r1 + 15 * 3_600_000, windows: { seen: 1, of: 2 } }),
      words: 'Uses all of Session for 2 windows · 1 of 2 · until 15:00',
    },
    {
      name: 'a count of windows whose end is not known yet',
      rule: { id: 'rule', metric: 'quotaPercent', limit: 50, account: 'cc-a', quotaWindow: 'session', from: 1_000_000, windows: 2 },
      status: status({ spent: 10, windows: { seen: 0, of: 2 } }),
      words: 'Keeps 50% of Session for 2 windows · 0 of 2',
    },
    {
      name: 'a share over a count of windows',
      rule: { id: 'rule', metric: 'quotaShare', limit: 20, account: 'cc-a', quotaWindow: 'five_hour', from: 1_000_000, windows: 2 },
      status: status({ spent: 6, windows: { seen: 0, of: 2 } }),
      words: '20% of Session over 2 windows · 6% used',
    },
    {
      name: 'a rule that is off says so and no usage',
      rule: { id: 'rule', metric: 'quotaShare', limit: 20, account: 'cc-a', quotaWindow: 'weekly', from: 1_000_000, enabled: false },
      status: undefined,
      words: '20% of Weekly (off)',
    },
    {
      name: 'a rule that starts later reads its start',
      rule: { id: 'rule', metric: 'quotaShare', limit: 20, account: 'cc-a', quotaWindow: 'weekly', from: r1 + 9 * 3_600_000 },
      status: undefined,
      words: '20% of Weekly from 09:00',
    },
  ]
  for (const each of cases) {
    it(each.name, () => {
      assert.strictEqual(RuleWords.words({ rule: each.rule, status: each.status, now: r1, moment: at }).words, each.words)
    })
  }

  it('an exhausted rule says so, for the danger ink', () => {
    const rule = { id: 'rule', metric: 'quotaShare', limit: 20, account: 'cc-a', quotaWindow: 'weekly', from: 1_000_000 }
    assert.isTrue(RuleWords.words({ rule, status: status({ spent: 21, state: 'exhausted' }), now: r1, moment: at }).exhausted)
    assert.isFalse(RuleWords.words({ rule, status: status({ spent: 6 }), now: r1, moment: at }).exhausted)
  })
})

describe('accountRules', () => {
  it('keeps the quota rules on an account, joined to their status by id', () => {
    const rules = RuleWords.accountRules({
      entries: [
        { budget: { id: 'share', metric: 'quotaShare', limit: 20, account: 'cc-a', quotaWindow: 'weekly', from: 1_000_000 } },
        { budget: { id: 'money', metric: 'costMicros', limit: 5 } },
      ],
      statuses: [{ ...status({ spent: 6 }), id: 'share' }],
      now: r1,
      moment: at,
    })
    assert.deepStrictEqual(rules, [{ account: 'cc-a', words: '20% of Weekly · 6% used', exhausted: false }])
  })
})
