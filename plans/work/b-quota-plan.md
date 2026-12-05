# Plan b-quota: `quotaShare` and `windows: N` budget rules

Implements the two DECIDED rows of [account-budgets.md](account-budgets.md) ("share over a period", "next N windows"):
enforced by `plugins/budgets`, read as sentences on the AI account card and in the AI accounts panel. Planner: read-only;
written 2026-12-05 against `main@origin` be228c22. Executors land slices in order, one jj revision each.

## Ground truth (read 2026-12-05)

1. `plugins/budgets/src/engine.ts`: `quotaPercent()` (L258) is the model: it reads `quotas` (account → windows), cached
   from `recordQuota` (L520, fed by the `observe` on `accounts.quota|observeRateLimits|list|refresh`, plugin.ts L131)
   and seeded once from `accounts.list`. `QuotaWindowLite` (L65) drops `resetsAt`. `active` (L142) filters on
   `from`/`until`. `admit` (L528), `statusOf` (L591), `subjectsOf` (L618) special-case `quotaPercent`.
2. `ai-accounts` keeps only windows whose `resetsAt` is null or in the future (accounts.ts L844): tests use readings
   with fixed future `resetsAt` (2100+), never the clock.
3. The card's sentences live in `plugins/ai-accounts/src/ui/status.ts` (`ruleWords` L95, `LoadRules` L210, by id through
   `budgets.list`; budgets depends on ai-accounts, never the reverse). The panel's Usage tab
   (`panel-detail.ts` `usageTab` L267) shows no rule today.
4. References: dshfiles `ai-accounts/src/quota-pace-model.ts` (used vs even pace across a window, reset jitter of 1 h:
   a reset is a `resetsAt` that moved later, never an exact match), DSH's quota card (bars, "resets in", the rule line).

## Semantics (DECIDED in account-budgets.md, made exact here)

1. `metric: 'quotaShare'`, `limit` = percent points of the window spendable over the rule's period (may exceed 100
   across several windows). Needs `account`, `quotaWindow` and `from` (CLI defaults `--from` to now): no implicit
   "first check" baseline, so re-setting a rule with a new `from` restarts it and the same `from` keeps it.
2. Baseline per (budget id, `from`, window id), stored in `budget_quota_baselines`: `used_at_start`, `resets_at`,
   `carried`, `last_used`, `resets_seen`. Created from the first reading at or after `from` (or the cached reading when
   the rule is first checked: a reading older than `from` over-counts, never under-counts).
3. A reading is a new window when its `resetsAt` is more than 1 h later than the stored one (dshfiles' jitter), or, with
   `resetsAt` null on both, when `usedPercent` dropped below `last_used`. Then `carried += last_used − used_at_start`,
   `used_at_start = 0`, `resets_seen += 1`. Otherwise `last_used = usedPercent`.
4. Spend = `carried + max(0, last_used − used_at_start)`, rounded; max over the matched windows (as `quotaPercent`).
   A missing reading keeps the last spend. No reading ever: `spent 0`, status `state: 'unknown'`, admit allows (same
   as `quotaPercent` today; the provider's own limit still holds).
5. `windows: N` (1–52) on `quotaPercent` or `quotaShare`, needs `from`. The window current at `from` is window 1. The
   rule's effective `until` is the stored `resets_at` once `resets_seen = N − 1`; it leaves `active` once
   `resets_seen ≥ N` or `now ≥` effective `until`. An explicit `until` still applies (earliest wins).
6. `BudgetStatus` gains `until: NullOr(Count)` (explicit or computed, `null` while unknown), `windows:
   NullOr({ seen, of })`, and `state` gains `'unknown'`. `forecast` stays `null` for both quota metrics.

## Slices in landing order

### S1 `feat(budgets): quotaShare metric and windows field in the budget contract`

1. Files: `plugins/budgets/src/contracts.ts` (metric literal, `windows` field, `coherent` rows, `BudgetStatus.until`,
   `.windows`, `'unknown'`), every exhaustive record on metric/state: `src/amount.ts`, `src/cli/budgets.ts` (`amounts`,
   `stateRole`: unknown → warning), `src/tui/budgets.ts` (its own metric literal list L7 and records),
   `src/ui/budgets.ts` + `ui/chip.ts` (`data-state="unknown"`: muted border, no colour), `src/windows.ts` (`units`).
2. Failing first: `plugins/budgets/test/kernel.test.ts` coherence table (L60-70) rows: `quotaShare` without `account`;
   without `from`; `windows: 2` on `calls`; `windows: 0`; `account` on `costMicros` names both quota metrics.
3. Behaviour: contract only; engine treats `quotaShare` as `quotaPercent` until S2 (statusOf sets `until: budget.until
   ?? null`, `windows: null`).
4. Run: `pnpm exec vitest run plugins/budgets/test/kernel.test.ts`, `node --run typecheck`, `node --run regen -- --check`
   (op schemas changed: regen and commit the output).

### S2 `feat(budgets): quotaShare counts a window's spend from a stored baseline`

1. Files: `src/store.ts` (one new migration: `budget_quota_baselines`, PK `(budget_id, from_at, window_id)`;
   `baseline`/`putBaseline`), `src/engine.ts` (`QuotaWindowLite` gains `resetsAt`; `quotaShare(budget)` beside
   `quotaPercent`; `recordQuota` advances baselines of active share/windows rules on that account before `thresholds`;
   `spentFor`, `statusOf` (`unknown`), `subjectsOf`, `recordSpend` skip list (L500, L512) treat both quota metrics alike).
2. Failing first, `plugins/budgets/test/kernel.test.ts`, one `it.live` with fixed readings (`R1 = 4_102_444_800_000`,
   `R2 = R1 + 7 days`), rule `{ id: 'share', metric: 'quotaShare', window: 'total', account: 'cc-a', quotaWindow:
   'weekly', limit: 20, from: 1_000_000 }`:
   1. before any reading: status `state: 'unknown'`, `spent: 0`; `echo` passes;
   2. `seven_day` 40 % @R1 → `spent 0`; 52 % @R1 → `spent 12`; 61 % @R1 → `echo` denied, reason contains
      `budget share (installation): 21% of 20%`;
   3. 3 % @R2 (reset) → `spent 21` carried, still denied; status `windows: null`;
   4. a second kernel on the same database file (restart) reports `spent 21`: the baseline is stored, not in memory.
3. Behaviour: exactly Semantics 2-4. Span `budgets baseline` per baseline write (budget id, window id, resets seen).

### S3 `feat(budgets): windows N ends a quota rule at its Nth reset`

1. Files: `src/engine.ts` (`active` consults an in-memory map of baselines, loaded with the definitions and updated by
   `recordQuota`; only rules with `windows` pay for it), `statusOf` (`until`, `windows`).
2. Failing first, same file: rule `{ id: 'next-two', metric: 'quotaPercent', limit: 50, windows: 2, from: 1_000_000,
   quotaWindow: 'session' }` with `five_hour` readings: 60 % @R1 → denied, status `until: null`, `windows {seen 0, of 2}`;
   10 % @R1+5h (reset) → `until: R1+5h`, `windows {seen 1, of 2}`; 70 % @R1+10h (2nd reset) → `budgets.status` no
   longer lists it and `echo` passes. Plus `windows: 1` → `until: R1` from the first reading.
3. Behaviour: Semantics 5. `budgets.list` still lists the definition; `budgets.get` shows its last status.

### S4 `feat(budgets): mao budgets set --windows, --from defaults to now for quota rules`

1. Files: `src/cli/budgets.ts` (`SetFlags.windows`, flag schema L553-557 texts name both quota metrics, `setInput`
   fills `from` with now when the metric is `quotaShare` or `windows` is set, `periodCell` prints
   `until Mon 09:00 (2nd reset)` / `until the 2nd reset`, `statusCells` prints `unknown`), `src/tui/budgets.ts` row.
2. Failing first: `apps/cli/test/budgets.test.ts` case: `mao budgets set wk --metric quotaShare --account cc-a
   --quota-window weekly --limit 20 --windows 2` then `mao budgets show wk` contains `from` (now) and
   `until the 2nd reset`; without `--account` it prints the coherence message and a `mao budgets set` hint.
3. Behaviour: flags generated from the op schema stay the source; only defaults and cells are hand-written.

### S5 `feat(ai-accounts): account card and panel read quota rules as live sentences`

1. Files: new `plugins/ai-accounts/src/ui/rule-words.ts` (moved `ruleWords` + `BudgetRule`, one implementation for
   card and panel, golden rule 15), `ui/status.ts` (`LoadRules` reads `budgets.list` and `budgets.status` by id, joins
   by id; rules not in their period show the dated sentence without usage), `ui/panel-state.ts` (`LoadRules` for the
   selected account, same two reads), `ui/panel-detail.ts` (`usageTab`: a "Rules" section under the bars, one row
   per sentence, `data-part="account-rules"`, a Budgets button reusing the card's `PressedBudgets` command target
   Settings › Budgets; nothing rendered when budgets is off).
2. Sentences (state and numbers from `budgets.status`, never computed in the view):
   1. `Keeps 10% of Weekly until Mon 09:00` (quotaPercent, unchanged);
   2. `20% of Weekly until Sat 23:00 · 6% used` / `· usage unknown` (quotaShare);
   3. `Uses all of Session for 2 windows · 1 of 2 · until 15:00` (windows, `until` once known);
   4. `20% of Session over 2 windows · 6% used`; ` (off)` suffix kept; an exhausted rule's line takes the danger ink.
3. Failing first: `plugins/ai-accounts/test/rule-words.test.ts` (table of the four shapes + unknown + off, fixed
   `Intl` with `timeZone: 'UTC'` passed in); `quota-card.effect.test.ts` scene: a share rule reads
   `20% of Weekly … · 6% used`; `panel.effect.test.ts` scene: Usage tab lists both rules and Budgets opens settings;
   two panel instances keep their own tab (existing pattern).
4. UX references: DSH quota card's rule line under the bars (one line, muted, link to settings); Linear's cycle
   "x of y · ends Fri" phrasing for counted periods; dshfiles `quota-pace-board` for "used of share". No pills: rows
   are text with the 4 px radius button kit; 44 px Budgets target on phone.
5. Proof: `MAOCODE_SCREENSHOTS=1 pnpm exec vitest run apps/web/test/account-status.system.test.ts` (one focused local
   browser file) gains a share + windows rule fixture; look at desktop 1280 and phone 390 shots of the card and the
   panel Usage tab; artifacts next to the existing account-status shots.

### S6 `docs(budgets): quotaShare and windows rules`

1. `plugins/budgets/README.md` (two rows), `plugins/budgets/features.json` + `ai-accounts/features.json` entries with
   the test paths, `plans/work/account-budgets.md` progress table (`quotaShare` ✓, `windows: N` ✓, Resume here →
   Settings › Budgets editor). Lead edits VISION.md.

## Gates per slice

Single files locally (`pnpm exec vitest run <file>`), `node --run typecheck`, `node --run lint:changed`,
`node --run fmt:check`, `node --run regen -- --check` after S1/S4. Batches (`plugins/budgets/test`,
`plugins/ai-accounts/test`, `apps/cli/test/budgets.test.ts`) through `remote-test.sh`, one at a time.

## Out of scope / open

1. Settings › Budgets editor for the four shapes (account-budgets.md: open question) — S5 only links to it.
2. "then stop" after N windows: a rule ending lifts its hold. Stopping needs a follow-up rule whose `from` is the
   computed `until`; not expressible without a new field (see FEEDBACK).
