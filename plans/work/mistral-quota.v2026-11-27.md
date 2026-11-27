# Mistral quota card: two buckets, one key

Plan only, 2026-11-27. Investigated read-only in `/Users/astahmer/dev/maocode-threads/thread-410c9f`; no repo file changed
except this plan. All paths are repo-relative unless absolute.

## 1. The need

The accounts card can only show what `accounts.quota` returned, and for Mistral both account kinds return `unknown`:

1. A `vibe` account: `plugins/ai-accounts/src/drivers.ts:493-508` sets `quota: null` and
   `quotaUnknown: 'Mistral Vibe shows monthly usage only in its interactive footer; usage windows stay unknown.'`.
   `accounts.quota` stores that as an unknown reading (`plugins/ai-accounts/src/accounts.ts:470`), so the card renders its
   note, `This CLI exposes no usage window.` / the reason (`apps/web/src/web/views/accounts-component.ts:424-428`).
2. An `api` account: `plugins/ai-accounts/src/accounts.ts:469` returns
   `'API keys have no plan windows; spend shows in usage.report.'`.

The real state on 2026-11-27 is two included monthly buckets for the same organization and key:
`Included API usage` 20.46 EUR of 25.50 EUR used (80.2 %), `Included Vibe & Studio usage` 0 EUR of 255 EUR used,
pay-as-you-go off, both resetting on the 1st. So the API credit is 80 % spent and the 255 EUR allowance is untouched,
while the card shows no number at all. That is the same failure as the DSH sibling card, which rendered Vibe's
`vibe_budget` as "Monthly allowance 100% left": the bucket that maocode can actually burn is the one nobody reads.

No maocode code reads `/v1/billing/budget` today (repo-wide grep, section "Evidence collected"). Mistral has no
provider-specific quota code at all: the only Mistral entries are the `vibe` kind's driver, whose quota is `null`, and the
generic `api` unknown. A repo-wide grep for `billing/budget`, `billing/subscription`, `vibe_budget`, `api_budget` finds
nothing; `api.mistral.ai` appears only in the recorded Vibe config dump `.tmp/plans/runtimes-c0/v3/export.json`.

Consequences today:
1. Routing and budgets cannot see the API credit: no window means `remainingPercent === null`
   (`plugins/ai-accounts/src/accounts.ts:71-76`, `:447-457`), so `models-routing` and `plugins/budgets` treat the key as
   unconstrained until a provider refuses it.
2. The user learns about the 25.50 EUR cap at 100 %, when the key stops working (payg is off); nothing warns.
3. A quota refusal from a Mistral request only reaches the card through `accounts.markRefused` (cool-down or reset), not as
   a usage reading.

## 2. What each maocode path bills

ai-accounts reads quota today through official CLI channels only: Claude `get_usage` over a stream-json control request
(parse `plugins/ai-accounts/src/drivers.ts:149-190`, driver `:192-245`), Codex app-server
`account/rateLimits/read` (`:306-340`, quota probe `:327-339`), OpenCode
`opencode api GET /api/experimental/usage/limits --standalone` (`:462-468`), Copilot and Vibe nothing (`:473-508`).
It never calls an HTTP billing endpoint itself.

| Path | Credential | Bucket billed | Evidence |
| --- | --- | --- | --- |
| ai-accounts `api` account (models routing) | `secret:ALIAS`, resolved server-side; sent as a Bearer API key | **api_budget** | `plugins/ai-accounts/src/accounts.ts:380-392` (status resolves the reference), `plugins/models/src/secrets.ts:18-30`, `plugins/ai-accounts/src/models-routing.ts:10`, `:29-34`; live probe 2026-11-27: an API-key `POST /v1/chat/completions` moves `api_budget.usage_percentage`, `vibe_budget` flat |
| agent-runtimes `vibe` session | the Vibe profile's own login: `VIBE_HOME`; maocode unsets only the inherited `MISTRAL_API_KEY` env var | depends on the profile: **api_budget** for the adopted `~/.vibe` here (its `.env` sets `MISTRAL_API_KEY`), **vibe_budget** only for a platform (browser/OIDC) sign-in with no API key | `plugins/agent-runtimes/src/protocol-vibe.ts:153-163`, `plugins/ai-accounts/src/drivers.ts:496-500`, `plugins/ai-accounts/src/detect.ts:33-39`, `plugins/ai-accounts/src/accounts.ts:114-120`, Vibe docs precedence below |

### 2.1 ai-accounts API-key path

1. Kind `api` is one of the six (`plugins/ai-accounts/src/contracts.ts:8-11`); it stores `secret:ALIAS` + `provider`
   only, never a key (`contracts.ts:23-45`, `accounts.ts:199-210`).
2. `models-routing` routes `models.invoke` through enabled `api` accounts of the model's provider prefix
   (`plugins/ai-accounts/src/models-routing.ts:29-34`, `modelsAccountOf` at `:10`), and `models` resolves the reference
   at call time (`plugins/models/src/provider.ts:265`).
3. Mistral is not a built-in models provider (`plugins/models/src/providers.ts:14-15`, `:35-44`: anthropic, openai,
   deepseek, openrouter, opencode-go, plus custom `baseUrl` providers), so a Mistral key is added either as one of those
   or as a custom provider with `baseUrl: 'https://api.mistral.ai/v1'` (`plugins/models/src/openai-compatible.ts:28-50`).
   The billing read proposed below keys off the account's `provider` string only, so it does not depend on that wiring.
4. A plain Bearer request with such a key bills **api_budget** (verified: plan alias `mistral-vibe-cli-latest` via
   `/v1/chat/completions` moved `api_budget`, `vibe_budget` stayed flat).

### 2.2 agent-runtimes `vibe` path

1. It spawns the official CLI headless, not ACP: `vibe -p <prompt> --output streaming --output-dir <tmp>
   [--auto-approve] [--model <alias> | --resume <session>]` (`plugins/agent-runtimes/src/protocol-vibe.ts:151-181`;
   runtime wiring `plugins/agent-runtimes/src/index.ts:86-95`). `plugins/acp/src/` has no `vibe` or `mistral` reference.
2. Credentials: the runtime passes `{ account, environment }` from the account plugin and nothing else
   (`plugins/agent-runtimes/src/contracts.ts:207-217`, `plugins/agent-runtimes/src/turn.ts:108-119`, `:272-330`).
   The child env is the calling terminal's env merged with the lease, where a `null` value removes an inherited variable
   (`plugins/agent-runtimes/src/process.ts:69-91`).
3. The `vibe` driver leases `{ VIBE_HOME: profileDir, MISTRAL_API_KEY: null }`
   (`plugins/ai-accounts/src/drivers.ts:496-500`). For an adopted default `~/.vibe` account, `VIBE_HOME` is dropped and
   only the null unset survives (`detect.ts:33-39` `defaultProfileEnvironment`, `accounts.ts:114-120` `environmentOf`;
   README rule at `plugins/ai-accounts/README.md:246-252`).
4. Vibe's own credential precedence is documented as shell env, then `~/.vibe/.env`, then the OS keyring
   (https://docs.mistral.ai/vibe/code/cli/api-keys-profiles, "the CLI uses the first key it finds, in this order").
   maocode strips the shell var but cannot strip the `.env` file, because it never opens a profile
   (`plugins/ai-accounts/src/detect.ts:43-47`, `README.md:246-252`).
5. This machine: `/Users/astahmer/.nix-profile/bin/vibe` is `vibe 3.1.5`; `~/.vibe/.env` exists and contains a
   `MISTRAL_API_KEY=` assignment (checked key name only, value never read). Therefore a maocode Vibe turn on the adopted
   `~/.vibe` profile authenticates with that API key and bills **api_budget**, not the 255 EUR Vibe & Studio bucket.
6. A second, private `VIBE_HOME` whose only credential is the platform sign-in (`vibe --setup` browser flow, no `.env`
   key, no inherited env key) is the only maocode Vibe path that can reach `vibe_budget`.
7. The accounts seam test proves no credential crosses it: the fixture leases an env-only profile
   (`plugins/agent-runtimes/test/accounts.system.test.ts:44-85`, env at `:73`), and the Vibe fixture leases
   `{ VIBE_HOME }` (`plugins/agent-runtimes/test/vibe.system.test.ts:51-62`, assertion at `:122-123`).

**Not verified** (needs one consented live Vibe turn): whether the keyring's browser-sign-in credential outranks the
`~/.vibe/.env` key, and therefore which bucket a given real profile uses when both exist. The proposed billing read does
not depend on that answer: it reports both organization buckets from whichever Mistral API key the account holds.

## 3. The endpoint and the exact fields

`GET https://api.mistral.ai/v1/billing/budget`, `Authorization: Bearer <key>`, one response. The shape below is from the
lead's live read-only probe on 2026-11-27; the numeric values are the console's, the JSON is illustrative:

```json
{
  "vibe_budget": { "usage_percentage": 0,     "initial_budget": 255,   "currency": "EUR", "reset_at": "...", "payg_enabled": false },
  "api_budget":  { "usage_percentage": 80.2,  "initial_budget": 25.50, "currency": "EUR", "reset_at": "...", "payg_enabled": false },
  "...": "top-level copies of the api_budget values"
}
```

Fields per bucket, all present in that probe:
1. `usage_percentage` — number 0-100, the currency-independent figure the console's bars use (80.2 for the API credit
   here; 20.46 / 25.50).
2. `initial_budget` — number, the bucket's limit (25.50 and 255).
3. `currency` — string; the console renders EUR, the literal value (`"EUR"`) is unverified.
4. `reset_at` — string; a `Date.parse`-able ISO timestamp (the DSH sibling parses it with `Date.parse`), first of month
   (the console said both buckets reset on the 1st).
5. `payg_enabled` — boolean, false here; the subscription endpoint also exposes `plan_name`, `payg_enabled`,
   `vibe_payg_enabled`, `enterprise`.
6. There is **no `used` amount**: derive `used = initial_budget * usage_percentage / 100` (20.46 from 25.50 × 80.2 %).
7. Top-level copies duplicate `api_budget`; parse only the two nested objects, never the copies.
8. Unverified: whether either bucket can be `null` (DSH treats a missing bucket as "no data", not zero), and the HTTP
   status for a key without usage permission (403) or a plan without billing (404); both must degrade to `unknown`.

## 4. Proposed card change

### 4.1 Extend the window schema (the exact type)

`plugins/ai-accounts/src/contracts.ts:61-70`, `QuotaWindow`, gains the amounts the card lacks. `ExtraUsage`
(`contracts.ts:73-80`) is the precedent for money fields; its `monthlyLimit` exists because it models one account-level
overage, while these are per-window amounts, so they belong on the window:

```ts
export const QuotaWindow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(['session', 'weekly', 'monthly', 'model', 'other']),
  usedPercent: Percent,
  resetsAt: Schema.NullOr(Millis),
  windowMinutes: Schema.NullOr(Count),
  /** The window's allowance and consumption in `currency`, when the provider reports amounts and not only a percent. */
  used: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  limit: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  currency: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
```

Why optional keys: `Quota` is stored as JSON (`plugins/ai-accounts/src/store.ts:27-33`, `quota TEXT` at `:30`), so old rows
without the fields still decode; no migration. Decoders that do not know the fields ignore them (budgets
`plugins/budgets/src/engine.ts:43-44`, TUI `apps/tui/src/app/screens/accounts.ts:10-21`). `AccountView`
(`contracts.ts:98-105`) is what the card consumes, so the schema extension reaches the UI without another shape.

### 4.2 New billing read (new file, one provider)

New `plugins/ai-accounts/src/billing.ts`, following the driver-per-kind shape of `drivers.ts`:

1. `MistralBudgetBucket` = `{ usage_percentage: Number, initial_budget: Number, currency: String, reset_at: NullOr(String),
   payg_enabled: NullOr(Boolean) }`, `MistralBudget` = `{ vibe_budget?: NullOr(bucket), api_budget?: NullOr(bucket) }`,
   decoded once with Effect `Schema` (repo rule: decode external data once).
2. `billingDrivers: Readonly<Record<string, BillingDriver>>` keyed by the account's `provider` string; `mistral` is the
   only entry. A `BillingDriver` carries `{ provider, url, parse(json, now) }`, mirroring `Driver.quota.parse`
   (`drivers.ts:31-37` `QuotaProbe`, `:58`), and no method for a key: the caller resolves `account.secret` through
   `deps.secrets` (`accounts.ts:380-392` is the existing pattern).
3. Window mapping (`api_budget` is the account's real cap, `vibe_budget` is informational on an API-key account):

```ts
{ id: 'api-credit',  label: 'API credit',     kind: 'monthly',
  usedPercent: clamp(api.usage_percentage),
  used: round2(api.initial_budget * api.usage_percentage / 100),
  limit: api.initial_budget, currency: api.currency,
  resetsAt: isoMillis(api.reset_at), windowMinutes: null }

{ id: 'vibe-studio', label: 'Vibe & Studio', kind: 'other',
  usedPercent: clamp(vibe.usage_percentage),
  used: round2(vibe.initial_budget * vibe.usage_percentage / 100),
  limit: vibe.initial_budget, currency: vibe.currency,
  resetsAt: isoMillis(vibe.reset_at), windowMinutes: null }
```

Labels stay short; the console's long names are `Included API usage` / `Included Vibe & Studio usage`. `kind: 'other'`
is deliberate: only `session | weekly | monthly` count toward `remainingPercent` and exhaustion
(`accounts.ts:71-76`, `:423-445`; `plugins/budgets/src/engine.ts:51`, `:224`), so hitting the Vibe allowance cannot mark
the API key exhausted, while the API credit can.
4. `extraUsage`: map `{ enabled: api.payg_enabled === true, usedPercent: null, used: null, monthlyLimit: null,
   currency: api.currency }`, or `null`. `quotaFrom` only honours it with `account.allowExtraUsage`
   (`accounts.ts:431-432`), so this stays read-only.
5. Failure shape: any non-OK status, decode failure, timeout, or missing bucket returns
   `unknownQuota(account, '<reason>; check usage in console.mistral.ai', now)` (`accounts.ts:447-457`), never a thrown
   `AccountCliFailure`: the card's Check button must not turn a 403 into an error banner. Never include the key.

### 4.3 Wire it into `accounts.quota` (functions to touch)

1. `AccountsDeps` (`accounts.ts:89-98`) gains `readonly http: Option.Option<HttpClient.HttpClient>`; absent means the
   billing read degrades to `unknown` with a hint (a bare `TestKernel` or an embedding without a client keeps working).
2. `quota()` (`accounts.ts:459-504`): after `driverOf`, branch before the two `unknownQuota` returns at `:469-470`:

```ts
const billing = billingDriverOf(account)          // kind 'api' + provider has a driver
if (billing !== null) return yield* save(yield* billingQuota(account, billing, now))
```

   `billingQuota` resolves `account.secret` with `deps.secrets`, GETs `billing.url` with
   `authorization: Bearer <key>` and `probeTimeout`, decodes, maps, then reuses `quotaFrom(account, reading, now,
   deps.settings.exhaustedCooldownMs)` (`:423-445`) and keeps the `markExhausted` step at `:502`, so exhaustion at 100 %
   with `payg_enabled !== true` persists until `reset_at` exactly as it does for a CLI reading. Annotate the span with
   `account.id` and `windows.count` (same as `observeRateLimits`, `accounts.ts:679`).
3. `readsDue` (`accounts.ts:686-702`): `readable` at `:699` must include a billing-readable account, or
   `accounts.refresh`/`select` never re-read it:
   `driver !== null ? driver.quota !== null : billingDriverOf(account) !== null`.
4. `plugins/ai-accounts/src/plugin.ts:76-106`: `const http = yield* HttpClient.HttpClient`, pass it into
   `makeAccounts`.
5. `packages/capability-builtins/src/builtins.ts:409-411`: wrap like watchtower, which already needs a client
   (`:46-47` `fetchClient`, `:468-469`):
   `withSetupServices<SqlClient.SqlClient, PlatformServices | HttpClient>(aiAccountsPlugin(config), Layer.merge(options.platform, fetchClient))`.
   `PlatformServices` (`:30`) has no `HttpClient` today.
6. `plugins/ai-accounts/test/harness.ts:98-112` (`accountsKernel`): add the client to the built services, with a
   `KernelOptions.httpClient` hook so tests can supply `HttpClient.make` + `Layer.succeed` (pattern:
   `plugins/backlog/test/fake-linear.ts:44-64`), not a mock library.

### 4.4 Render the amounts

1. `apps/web/src/web/views/accounts-component.ts:349-359`, `windowBar`: take the `QuotaWindow` instead of
   `(label, usedPercent, resetsAt)` and render, keeping the current substring when no amounts exist (the existing test
   asserts `Session · 42% used`, `apps/web/test/accounts.effect.test.ts:84`):
   `API credit · 20.46 / 25.50 EUR · 80% used · resets Dec 1, 00:00`.
   Format money with `toFixed(2)` (repo uses `toFixed`, not `Intl`: `apps/web/src/web/views/budgets.ts:64`); omit the
   amounts segment when `used`/`limit` are null.
2. `:424-432`: pass each window object; the empty-window note stays `view.quota.reason ?? 'This CLI exposes no usage
   window.'` (`:428`). Verify at 390 px: the line is longer, so allow wrap rather than clipping.
3. `apps/tui/src/app/screens/accounts.ts:66-71` needs no change: `quotaText` reads `remainingPercent`, which now reflects
   the API credit.
4. `plugins/mcp/src/harness-exposures.ts:591-601` needs no change: the `LEFT` column is `quota.remainingPercent`.

### 4.5 Copy and docs

1. `plugins/ai-accounts/src/drivers.ts:506`: the Vibe hint is now false ("usage windows stay unknown"). Replace with a
   recovery path, e.g. `Mistral bills two buckets and an API key can read both: add one with accounts.add --kind api
   --provider mistral --secret secret:MISTRAL_API_KEY, then accounts.quota reads them.` Update
   `plugins/ai-accounts/test/drivers.test.ts:215-216`, which asserts `/interactive footer/`.
2. `plugins/ai-accounts/src/contracts.ts:223-231`: extend the `accounts.quota` description to name the provider billing
   read (`GET /v1/billing/budget` for Mistral: API credit and Vibe & Studio, EUR, reset date), then regenerate
   `docs/reference/operations.md` and `docs/reference/commands.md` with
   `node --run regen -- --only docs/reference/operations.md` (`tooling/regen/main.ts:9-17`, `package.json:22`).
3. `plugins/ai-accounts/README.md`: quota row at `:34`, the Vibe rule at `:246-252`, open item 10 at `:334-335`.
4. `plugins/ai-accounts/features.json`: the `routing` proof list, with the new test name.

## 5. Open questions and risks

1. **The Vibe row still cannot read its own bucket.** Option A (shipped slice): the billing read attaches to `api`
   accounts, whose `secret:` is the only credential maocode is allowed to hold; both windows render on that card, and the
   `vibe` row keeps `unknown` with the new hint. Option B (if the user wants the Vibe row itself to show the bucket):
   add an optional `billingSecret: secret:ALIAS` to `Account` for any kind, one store migration (new `billing_secret`
   column), the add form and the CLI flag. Option C (borrow the `mistral` api account's secret while reading a vibe
   account) couples accounts implicitly and should be rejected.
2. **Which bucket a Vibe turn bills is inferred, not measured.** The chain is `.vibe/.env` key + Vibe's documented
   precedence + maocode stripping only the env var. One consented maocode Vibe turn, followed by a `/v1/billing/budget`
   re-read, settles it (expect `api_budget` to move). Until then do not claim in UI copy that maocode Vibe sessions use
   the Vibe allowance.
3. **Undocumented endpoint.** `/v1/billing/budget` is not in the public API reference (the DSH sibling notes the same), so
   a 403/404 or a shape change must remain `unknown`, never an error card and never guessed zeros.
4. **Routing at 100 %.** With payg off, an exhausted API credit marks the account exhausted until `reset_at` and
   `accounts.select` stops leasing it. Intended, but the refusal hint must name the console and the reset
   (`accounts.ts:423-445`, `:447-457`).
5. **One HTTP call per stale read.** `quotaTtlMs` (default 5 min) and `probeTimeoutMs` (5 s,
   `plugins/ai-accounts/src/options.ts:31`, `:50`) bound it; offline or a slow API degrades to `unknown`. Mistral's rate
   limits for this endpoint are unknown.
6. **Top-level duplicate values** may drift from the nested ones; parse nested only.
7. **Money formatting.** `currency` is displayed verbatim; if a future bucket is not EUR the label still works.
   `used` is derived, so it can differ from the console by rounding; show two decimals and keep the raw percentage for
   the bar and `remainingPercent`.
8. **Provider identity.** The read keys off `account.provider === 'mistral'`; whether the user's key is registered as an
   `api` account at all is a setup step, not code. Without one, no card can read anything (maocode never opens
   `~/.vibe/.env`).
9. **Remote accounts.** CLI quota reads stay local-only today (`accounts.ts:471-472`); the billing read needs no CLI
   profile, so allowing it on any host is possible but untested. Keep v1 local-only and say so, or allow it explicitly.

## 6. Verification

1. Unit parse and mapping: `pnpm exec vitest run plugins/ai-accounts/test/billing.test.ts --run` — both buckets,
   api-only, missing/null bucket, 403, malformed body, `used` derivation, ISO reset to millis, no key in any reason.
2. Kernel path: `pnpm exec vitest run plugins/ai-accounts/test/accounts.test.ts --run` with the fake `HttpClient` layer —
   `accounts.quota` returns `state: 'known'`, two windows (`api-credit` monthly with used/limit/currency, `vibe-studio`
   other), `remainingPercent` from the API credit only, `exhausted` at 100 % when `payg_enabled: false`, `unknown` with a
   hint on failure, and `readsDue` re-reads it.
3. Card: `pnpm exec vitest run apps/web/test/accounts.effect.test.ts --run` — new fixture renders
   `API credit · 20.46 / 25.50 EUR · 80% used` and the old `Session · 42% used` still matches; check 390 px wrap.
4. Gates: `node --run typecheck`, `node --run lint`, `pnpm exec oxfmt --check <touched files>`,
   `node --run regen -- --check`.
5. Live, read-only, by the user (never in CI, never printing the key):
   `MAOCODE_SECRET_MISTRAL_API_KEY=… mao accounts add --id mistral-api --kind api --provider mistral
   --secret secret:MISTRAL_API_KEY` (`packages/runtime-contracts/src/secrets.ts:29-32` for the env name), then
   `mao accounts quota mistral-api` → two windows with 20.46 / 25.50 and 0 / 255, reset 2026-12-01, no key in the output;
   `mao accounts list` LEFT shows about 20 %, not 100 %.
6. Cross-check against console.mistral.ai the same day. Then the one consented maocode `vibe` turn and a second
   `/v1/billing/budget` read to settle section 5.2 (expect `api_budget` to move).

## Evidence collected (2026-11-27)

1. `grep -rn "billing/budget|api.mistral.ai|billing/subscription|vibe_budget|api_budget"` over the repo: no billing read
   anywhere; the only `api.mistral.ai` hits are Vibe config dumps under `.tmp/plans/runtimes-c0/v3/export.json`.
2. `~/.nix-profile/bin/vibe --version` → `vibe 3.1.5`.
3. `~/.vibe/.env` exists (mode 0600) and assigns `MISTRAL_API_KEY` (name checked with a regex that strips values; the
   value was not read or printed).
4. Code reading as cited above. The DSH sibling checkout at `~/dev/dshfiles` still has the
   pre-fix `vibe_budget`-only parser (`plugins/@dshfiles/ai-accounts/src/mistral-account.ts:183-231`), so the endpoint
   fields in section 3 come from the 2026-11-27 probe in the task context, not from that checkout.
