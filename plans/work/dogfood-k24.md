# Dogfood K24: the Mistral API credit on the Accounts card

Dogfood session on the Vibe runtime, 2026-11-29. Task from the fleet queue: TRACKER O6 "show the Mistral API quota on
the quota card". Scratch instance only, no real key: every fixture uses `secret:` references and the recorded
`/v1/billing/budget` body from `plugins/ai-accounts/test/mistral-billing.test.ts`.

## 1. What the agent chose to do

The read side was already landed (`1205bd80` and after), so the session started by answering "what does
`accounts.quota` actually return for a Mistral API account" and then looked at what the card makes of it.

1. `accounts.quota` on a `kind: 'api'`, `provider: 'mistral'` account takes the Mistral branch
   (`plugins/ai-accounts/src/accounts.ts:484-488`) and calls `mistralQuota` (`:462-478`): it resolves the `secret:`
   reference server-side, GETs `https://api.mistral.ai/v1/billing/budget` once (`plugins/ai-accounts/src/mistral-billing.ts:44-56`),
   and returns `state: 'known'` with two windows — `api-credit` (`monthly`, money) and `vibe-studio` (`other`, money) —
   plus `remainingPercent` from the money windows only, `exhausted` when a *plan* window (`session`, `weekly`,
   `monthly`: `accounts.ts:73`) is at 100 % and pay-as-you-go is off (`:434-445`), `exhaustedUntil` from `reset_at`,
   and a `reason` that names the unreadable bucket when the body has only one.
2. What the card drew from that: the window line (`API credit · 20.45 / 25.50 EUR · 80% used · resets …`) and a bar
   whose color turns `exhausted` at 100 % — and nothing else. Neither **how much credit is left** (the user has to
   subtract two numbers) nor **that routing had started skipping the account, and until when**
   (`quota.exhausted` / `quota.exhaustedUntil` were read by nothing in the view). That is the O6 gap.

## 2. Is API credit spent before the subscription?

No. Nothing in maocode orders the two buckets; the bucket is decided by which account a turn runs as, and that is
asked by provider and kind, never by bucket balance:

1. Model calls route to **API-key accounts only**: `plugins/ai-accounts/src/models-routing.ts:39` (and `:118`) invokes
   `accounts.select` with `kind: 'api'`, so a Mistral model call bills `api_budget`.
2. A **Vibe turn runs through the CLI's own stored sign-in** (`plugins/ai-accounts/src/drivers.ts:493-508`): the
   `vibe` driver has `quota: null` and the turn uses the profile's login, so it bills `vibe_budget` and never touches
   the API key.
3. Only API-credit exhaustion can skip an account: the 100 % `monthly` window marks it (`accounts.ts:434-445`), the
   mark is stored by `accounts.quota` (`:486`), and `accounts.select` skips it while `exhaustedUntil` is in the future
   (`:837-841`). `vibe-studio` is kind `other`, so it never exhausts anything (`planKinds`, `:73`).

So an exhausted 25.50 EUR credit stops *API-key* routing and leaves Vibe turns alone; the reverse is also true — the
255 EUR Vibe & Studio allowance is reported but never gates a turn. Which subsection of the credit a given request
bills is a provider-side question this checkout cannot answer; what it can say is that the two account kinds never
share a bucket in the code.

## 3. What changed

`apps/web/src/web/views/accounts-component.ts`:

1. `leftText` (`:68`) puts the money that is left under each money window: `5.05 EUR left`. It is derived from
   `limit - used`, which is already the provider's own numbers, so no extra read is added.
2. `exhaustedText` (`:72`) renders one note on an exhausted row: `Quota spent, so routing skips this account until
   Jan 1, 12:00 AM. Wait for the reset, top up, or add another account.` The note is drawn from `quota.exhausted` and
   `quota.exhaustedUntil` alone, so it covers every provider, not just Mistral, and it names the recovery path
   (Writing-plugins rule 4) instead of leaving the row looking healthy with a red bar.
3. `momentText` (`:63`) is the one date format `resetText` and `exhaustedText` share.

`apps/web/test/accounts.effect.test.ts`: one new scene, `says how much credit is left, and until when a spent account
is skipped`, over the fixture quota the ai-accounts tests return.

Red, on unchanged code: `pnpm exec vitest run apps/web/test/accounts.effect.test.ts` → 1 failed, 8 passed, assertion at
`accounts.effect.test.ts:181` (`0.00 EUR left` not found). Green after the change: 9 passed.

## 4. Findings, ranked

1. **Fixed — exhausted state was invisible in words.** A spent API credit showed a red bar and the same
   `80% used`-style line; `accounts.select` was already skipping the account (`:837-841`) with nothing on screen
   saying so or until when.
2. **Fixed — credit left required mental arithmetic.** The card showed used and limit; the number a cap is about
   (what remains) is now drawn.
3. **Open — no reading on the first-run card.** `AccountsNoDeps` is shared with the onboarding scope, so the note does
   appear there; but a `vibe`-only setup has no `api` account and so no credit reading at all
   (`drivers.ts:503-505`, by design). The next step for that user is the plan's `mao accounts add --kind api`
   (`plans/work/mistral-quota.v2026-11-27.md` §6.5), which the card does not yet offer as a button.
4. **Open — no live confirmation.** No real key was used this session (order trap), so `api-credit` percentages come
   from the recorded fixture, not from a fresh `/v1/billing/budget` read. The live check in
   `plans/work/mistral-quota.v2026-11-27.md` §6.5 stays unrun.
5. **Open — 390 px is unchecked by a browser test.** The new lines wrap (`styles.window` is a column), and no test
   asserts the phone layout of this view.

## 5. Verification

1. `pnpm exec vitest run apps/web/test/accounts.effect.test.ts` → 9 passed.
2. `pnpm exec vitest run plugins/ai-accounts/test/mistral-billing.test.ts` → 3 passed (read unchanged; the seam).
3. `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`,
   `node --run features:check`.
