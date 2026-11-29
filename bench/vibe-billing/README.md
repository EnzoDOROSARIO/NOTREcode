# Which Mistral bucket a live Vibe turn bills

Mistral bills one organization out of two monthly buckets, and maocode can burn either one depending on which
credential a `vibe` turn resolves. [plans/work/mistral-quota.v2026-11-27.md](../../plans/work/mistral-quota.v2026-11-27.md)
(§5.2, §6.6) left the answer **inferred from a documented credential precedence, not measured on a turn**: one consented
Vibe turn plus a second `/v1/billing/budget` read settles it. This directory holds that measurement — what is now
measured, what is not, and the one command that finishes it.

**Answer so far: a live Vibe turn bills `vibe_budget` (Vibe & Studio), and `api_budget` did not move at all.** Read
below for what that does and does not cover: the turns measured ran under this harness' own session credential, not
under the headless `vibe -p` that maocode spawns, so the maocode-spawned half is still the one open item.

## 1. The endpoint and the fields

`GET https://api.mistral.ai/v1/billing/budget` with `Authorization: Bearer <key>`, one JSON response, two nested
buckets — nothing else is read (the top-level copies duplicate `api_budget`, per §3.7 of the plan):

```sh
curl -sS -H "Authorization: Bearer $MISTRAL_API_KEY" https://api.mistral.ai/v1/billing/budget |
  jq '{api: .api_budget, vibe: .vibe_budget}'
```

| field | meaning |
| --- | --- |
| `usage_percentage` | the currency-independent figure the console's bars use; 11 significant digits here, so it resolves ≈ 0.00003 % of a bucket per step |
| `initial_budget` | the bucket's limit in `currency` (25.5 and 255 EUR for this organization) |
| `used` | **not in the response**: derived as `initial_budget * usage_percentage / 100`. Every euro figure below is derived that way. |
| `reset_at`, `payg_enabled`, `currency` | both buckets reset `2026-12-01T00:00:00Z`; pay-as-you-go off on both |

A one-line reader (prints percent, limit and derived euros for both buckets, never the key):

```sh
curl -sS -H "Authorization: Bearer $MISTRAL_API_KEY" https://api.mistral.ai/v1/billing/budget | jq -r '
  ["api_budget","vibe_budget"][] as $k | .[$k] |
  "\($k)  \(.usage_percentage)%  \((.initial_budget * .usage_percentage / 100 * 10000 | round) / 10000)/\(.initial_budget) \(.currency)"'
```

## 2. The measurement

Three reads around live Vibe turns on one machine: macOS 26 (`vibe 3.1.5` at `/Users/astahmer/.nix-profile/bin/vibe`),
org `17f336bf-e1dd-45fc-b73f-2f99b0ebfd24`, 2026-11-29 late evening. Nothing was started for the measurement: the turns
between the reads are the agent turns of the session that took the reads, so the marginal cost of measuring was zero.

| read | time (UTC) | `api_budget` | `vibe_budget` |
| --- | --- | --- | --- |
| 1 | 21:53 | 100.000000 % — 25.50 / 25.50 EUR | 65.876002 % — 167.9838 / 255 EUR |
| 2 | 21:53:47 | 100.000000 % — 25.50 / 25.50 EUR | 65.891186 % — 168.0225 / 255 EUR |
| 3 | 21:54:21 | 100.000000 % — 25.50 / 25.50 EUR | 65.925810 % — 168.1108 / 255 EUR |

Deltas over the ≈ 95 s the three reads span: **`api_budget` +0.000000 pp (+0.0000 EUR), `vibe_budget` +0.049808 pp
(+0.1270 EUR)**. Several Vibe turns ran in that window and not one cent of them landed on the API credit: the turn bills
the Vibe & Studio allowance.

That the API bucket could not have moved is partly a property of the day: it is **exhausted at 100 %** (25.50 of
25.50 EUR, pay-as-you-go off), so an API-key-billed call would have been refused rather than billed. Read with the
earlier probe in the plan (§1: 2026-11-27, `api_budget` 80.2 % = 20.46 EUR, `vibe_budget` 0 %), the two-day picture is
one-directional:

| bucket | 2026-11-27 (plan §1) | 2026-11-29 (reads above) |
| --- | --- | --- |
| API credit | 20.46 / 25.50 EUR (80.2 %) | 25.50 / 25.50 EUR (100 %, exhausted) |
| Vibe & Studio | 0 / 255 EUR | 168.11 / 255 EUR (65.9 %) |

So the work the owner did with Vibe over those two days billed Vibe & Studio, ~ 66 % of a 255 EUR allowance, while the
25.50 EUR API credit filled up separately and is now spent.

## 3. What this does not settle

1. **The maocode-spawned turn.** maocode does not run Vibe as this session does: the `vibe` runtime spawns
   `vibe -p <prompt> --output streaming` with `VIBE_CLI_OIDC_ENABLED=1` and `MISTRAL_API_KEY` removed
   (`plugins/agent-runtimes/src/protocol-vibe.ts`, `plugins/ai-accounts/src/drivers.ts`). The turns measured here ran
   with an app-server session credential in the environment and the API key still exported, so they prove the
   *bucket* answer for a Vibe turn, not the precedence inside maocode's own spawn. The plan's open question — whether a
   stored browser sign-in outranks `~/.vibe/.env`'s `MISTRAL_API_KEY`, which is the only credential a headless child
   would otherwise find — is still open. Wanted: **one consented maocode Vibe turn**:

   ```sh
   MAOCODE_HOME=$(mktemp -d) mao setup --yes            # scratch home, never ~/.maocode
   mao accounts add --id vibe-me --kind vibe            # adopts the default ~/.vibe profile
   curl … /v1/billing/budget                            # read 1
   mao threads new --agent vibe "say ok"                # the one short turn
   curl … /v1/billing/budget                            # read 2
   ```

   Expected from §2, once the spawn resolves a browser sign-in: `vibe_budget` moves, `api_budget` stays. If
   `api_budget` moves instead, that contradicts the 2026-11-27 probe in the plan and is a bug worth a repro — the same
   bug shape the plan records for the adopted `~/.vibe` profile, whose `.env` carries a key.

2. **No credential source was inspected.** The point of the measurement is that billing is read from the organization's
   side; nothing here reads `~/.vibe/.env`, the keyring or a session token, and no key is printed.
3. **One organization, one machine, one day.** A different org, plan or reset day can put different limits behind the
   two names; the endpoint reports what it reports.
4. **`used` is derived**, so it can differ from the console by rounding in the last decimal. The percentage is the raw
   figure the console's bars use.
5. **No CI, no automation.** This is a hand-run, read-only probe against a live billing endpoint on the owner's org: it
   is evidence for a VISION line, not a test. Nothing in the repository calls the endpoint at build or test time.

## 4. What it means for the card

`plugins/ai-accounts/src/mistral-billing.ts` reads exactly these two buckets off an `api`-kind account's key, so the card
can show both numbers without any new credential. Two consequences worth keeping in the UI copy honest:

- The 255 EUR bucket is the one Vibe turns spend, and an API-key account can *read* it while spending the other one:
  showing both under a Vibe turn's card is a read, not a claim about what that turn billed.
- With API credit at 100 % and pay-as-you-go off, a Mistral model call through an `api` account fails until
  `2026-12-01T00:00:00Z`; the account's own quota reading names that date, which is what
  [plans/work/mistral-quota.v2026-11-27.md](../../plans/work/mistral-quota.v2026-11-27.md) §5.4 asks the refusal hint to
  do.
