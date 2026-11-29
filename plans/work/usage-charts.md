> Status (2026-11-29): `LANDED` (A–D). Owner ask O2 (11-26): usage charts across providers, accounts, models and projects
> (like dshfiles' usage/ai-accounts panels and tokitoki's dashboard). Chunks A–D below; D carries the evidence.

# Usage charts: what the harness already knows, and the four breakdowns

## 1. What is recorded today (read from the tree, 2026-11-29)

`usage.record` (`plugins/observability/src/contracts.ts:88`) already stores, per model call: `provider`, `model`,
`participant`, `thread?`, `inputTokens`, `outputTokens`, `cachedTokens`, `cacheWriteTokens`, `costMicros`, `measured`,
`at`. Two recorders write it: `plugins/models/src/models-plugin.ts:32` (native loop, one per `Finish` part) and
`plugins/agent-runtimes/src/turn.ts:174` (each external CLI `Usage` event). `usage.report` groups by
`participant | thread | model`.

**What is missing for the owner's four breakdowns:**

| Dimension | Field exists upstream | Reaches the usage row today |
| --------- | --------------------- | --------------------------- |
| provider  | `Finish.provider` (`plugins/models/src/contracts.ts`), `ExternalEvent.Usage.provider` | ✅ `provider` column |
| account   | `Finish.account` (`string \| null`), the leased account in `agent-runtimes/src/turn.ts:299` | ❌ dropped by both recorders |
| model     | `Finish.model`, `ExternalEvent.Usage.model` | ✅ `model` column |
| project   | `Thread.project`; `invocation.scope.project` is set by the native turn (`agent-loop/src/turn.ts:131`) | ❌ never written (native turns carry it in scope, nothing reads it) |

So chunk A is **the operation with a Schema**, not a query bolted onto the UI: two columns, two `groupBy` values, and
filters, so the chart reads one `usage.report` per dimension.

## 2. The four groupings and the exact fields each needs

The same aggregate answers all four; only the grouping key changes. One call per dimension:

1. **provider** — key `provider`; fields: `calls`, `inputTokens`, `outputTokens`, `cachedTokens`, `cacheWriteTokens`,
   `costMicros`, `estimatedCalls`.
2. **account** — key `account` (null = "no account", a provider billed directly or an unattributed CLI turn). Same
   fields; `estimatedCalls` matters most here because a subscription CLI's cost is an estimate.
3. **model** — key `model` (provider/model id, as `Finish` reported it, so a fallback shows the model that answered).
4. **project** — key `project` (the thread's project at record time; null = a thread with no project). Same fields, plus
   `calls` as the count that makes a $0 subscription turn visible at all.

Free — not part of the ask, kept because it exists — `thread` (with titles from `threads.list`) and `participant`.

**Aggregation window.** The query keeps `from` (inclusive) / `to` (exclusive), epoch ms. The UI sends one of four: last
24 h, last 7 d, last 30 d, all time (no bounds). The report is a range aggregate, not a time series: bucket-per-hour is
`DEFERRED` (§5).

**Read operation shape** (one operation, six channels from one exposure):

```
usage.report {
  groupBy: 'participant' | 'thread' | 'model' | 'provider' | 'account' | 'project'   // required
  from?: number, to?: number            // epoch ms, from inclusive, to exclusive
  participant?, thread?, model?, provider?, account?, project?   // optional filters
} -> { groups: [{ key: string | null, calls, inputTokens, outputTokens, cachedTokens,
                  cacheWriteTokens, costMicros, estimatedCalls }] }   // sorted by key, nulls first
```

## 3. Ordered chunks (disjoint files)

1. **A — the operation.** `plugins/observability/src/contracts.ts` (record `account`/`project`, `UsageGroupBy` + query
   filters), `usage-store.ts` (memory key map + filters), `usage-store-sql.ts` (migration `003` adds both columns; keys,
   filters, GROUP BY), `usage-plugin.ts` (default `project` from the invocation scope, `account` from the input),
   `usage-lines.ts` (no change to the printed row), `cli/usage.ts` (`--by` gains the four, filters gain `--account
   --project --provider`), `plugins/observability/test/usage.test.ts`. **Proof:** grouping + filtering per dimension on
   the SQL store *and* the memory store, and a legacy row (pre-migration) grouped under `null`.
2. **B — the producers.** `plugins/models/src/models-plugin.ts` (pass `part.account`), `plugins/agent-runtimes/src/
   contracts.ts` (`ExternalTurnInput.project?`), `src/plugin.ts` (pass `thread.project`), `src/turn.ts` (pass
   `account`/`project`). **Proof:** the existing system tests already assert the recorded group; add the account/project
   assertion to `plugins/models/test/models.test.ts` and `plugins/agent-runtimes/test/external.system.test.ts`.
3. **C — the view.** `apps/web/src/web/views/usage-component.ts` (one `usage.report` per shown dimension, totals tiles,
   CSS bars), `apps/web/src/web/url-state.ts` (`usageBy`, `usageRange`), `apps/web/test/usage.effect.test.ts`,
   `apps/web/test/usage-settings.system.test.ts`, `apps/web/test/web.system.test.ts`, `apps/web/test/url-state*.test.ts`,
   `plugins/observability/features.json` (evidence). **Proof:** Scene/Story tests over the real Command against a real
   kernel (`tooling/ui-scenes/kernel.ts` builds a scene; the unit proof over the aggregation is `usage.test.ts`), plus
   Playwright: charts drawn, 390 px, keyboard-only.
4. **D — the record.** `VISION.md` line under §9, the decision row in `plans/09-decisions.md`, this file's status,
   `plugins/observability/README.md`, screenshots under `apps/web/artifacts/` refreshed with `MAOCODE_SCREENSHOTS=1`.

## 4. Non-goals (this ask)

1. No second view: the existing Settings › Usage *is* the chart panel, and the dock shows the same island.
2. No time-series buckets, no quota gauges (accounts already own quota: `accounts.list`'s `QuotaWindow`).
3. No invented numbers: an empty report draws the first step (`Start a thread`), and an estimated call keeps the `≈`
   marker wherever cost is drawn.

## 5. Deferred, with the reason

1. **Hourly/daily buckets** (`DEFERRED`): needs a bucket key in both stores (`at / 3 600 000`) and a `bucket` field in
   the report; the four breakdowns the owner asked for do not need it, and a chart that lies about a window is worse than
   no chart. Recorded in [plans/31-deferred.md](../31-deferred.md).
2. **Per-account quota on the chart** (`DEFERRED`): `accounts.list` reads quota through each provider CLI (seconds, and
   `unknown` for Vibe); the usage chart stays on recorded calls.
3. **Machine dimension** (`DEFERRED`): tokitoki has `machine`; maocode's usage rows carry no host. A remote-origin
   column would be a new recorder field, not a chart change.
