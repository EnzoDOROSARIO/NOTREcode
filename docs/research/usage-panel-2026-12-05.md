# Usage panel: dshfiles, OpenAI, Anthropic, Vercel, Cursor (2026-12-05)

Owner round 28 item 11: the Usage panel must reach dshfiles' Usage page (owner screenshots r28-img10..12) and beat it
where the leaders of the category do better. Method: the `replicate-best` skill.

## References

1. **dshfiles Usage** (`~/dev/dshfiles/plugins/@dshfiles/usage`, README, `panel.tsx`, `charts.tsx`,
   `usage-spend-map.tsx`, `request-log.tsx`, `tools-tab.tsx`; owner screenshots r28-img10..12, plugin screenshots
   `docs/screenshots/usage-{request-log,quota-tab,activity-report,charts}.png`). Seen.
2. **OpenAI platform, Analytics › Usage** ([help article](https://help.openai.com/en/articles/10478918-api-usage-dashboard)).
   Read: group by project/user/model, metrics picker (input, uncached, cached, cache write, output), interval
   1d/1h/1m/Auto, "Other" bucket after grouping, line/bar switch, table tabs per breakdown, CSV export, UTC only.
3. **Anthropic Claude Console, Usage and Cost** ([help article](https://support.claude.com/en/articles/9534590-cost-and-usage-reporting-in-the-claude-console)).
   Read: filters by workspace, model, month, API key; bars clickable down to hour and minute; rate-limited requests;
   rate-limit use with the cache rate beside it; CSV export.
4. **Vercel usage / monitoring** ([monitoring docs](https://vercel.com/docs/query/monitoring)). Read: date, granularity
   and chart type filters; included-vs-used meters per product _(recall)_.
5. **Cursor dashboard Usage tab** ([forum thread](https://forum.cursor.com/t/per-request-cost-no-longer-visible-on-usage-tab-of-dashboard/151812)).
   Read: a per-request table (date, model, tokens, cost) people rely on; users complained when cost per request left it.

## Anatomy of dshfiles' page (the replica target)

1. Header: icon, "Usage", indexing state, one line under it. Tabs: Overview, Quota, Requests, Tools (underlined tab row).
2. Filter bar, one row: range segmented control (Today, 7 d, 30 d, 1 y) + Custom (calendar popover), Grain select,
   Group select, Purpose select. 32 px controls, 6 px radius, quiet borders.
3. Totals card: three tiles (Cost (estimate), Tokens, Requests), each with a green/red arrow and "% vs previous
   period"; "More numbers" disclosure.
4. Usage over time card: Cost / Tokens / Requests switch, caption "Daily · by model · list-price estimate", stacked
   bars, legend under the axis.
5. Where it went: the total node on the left ("$2,665 · All accounts · 29 nov. – 5 déc."), curves fanning out to one
   row per key (brand mark, name, bar, "$2,339 · 88%"), "N more" row, Share by Models / Accounts / Projects / Purpose.
6. Usage distribution table: Model, Requests, Threads, Tokens, Cost (sorted ↓), "Show breakdown" for token types,
   `*` marks partial totals.
7. Daily calendar: weekday header, one cell per day, the busiest filled in the accent.
8. Two-up charts: Tokens (input, cache read, cache write, output), Cache hit ratio (line), Requests and failures
   (stacked), Latency percentiles (TTFT p50/p90, duration p50/p90).
9. Top threads by cost: title · project, "$934 · 4 760 req".
10. Requests tab: status chips with counts (All, OK, Aborted, Failed), search, table (model + provider · purpose,
    when, project, input, cache read, output, cost, duration, TTFT, status with the reason).
11. Tools tab: tiles (calls, success rate, interruptions, wall time, returned tokens, busiest category), calls over
    time, most-used tools, per-tool table.

## Element → best → notrecode today → verdict

| Element                | Best                             | notrecode before          | Verdict                                                                                       |
| ---------------------- | -------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------- |
| Tabs and filter bar    | dshfiles                         | breakdown chips, 4 ranges | Copy: four tabs, range + Custom, Grain, Group, Purpose, all in the URL                        |
| Totals with deltas     | dshfiles                         | one total line            | Copy, plus failures, threads, cache hit and cost per request under "More numbers"             |
| Usage over time        | OpenAI (Other bucket, Auto)      | none                      | Copy dshfiles' stacked bars; adapt OpenAI's Other (six series) and Auto grain                 |
| Where it went          | dshfiles                         | bar list                  | Copy the fan of curves and the share switch                                                   |
| Distribution table     | dshfiles / OpenAI table tabs     | phone-only table          | Copy with a breakdown toggle and sortable columns                                             |
| Daily calendar         | dshfiles                         | none                      | Copy                                                                                          |
| Token split, cache hit | OpenAI metrics, dshfiles charts  | none                      | Copy dshfiles' two charts (uncached, cache read, cache write, output)                         |
| Requests and failures  | dshfiles; Anthropic rate-limited | none                      | Copy; failures carry the typed reason (`rate-limited`, `overloaded`)                          |
| Latency percentiles    | dshfiles                         | none                      | Copy TTFT and duration p50/p90                                                                |
| Top threads            | dshfiles                         | thread breakdown          | Copy; a row opens the thread                                                                  |
| Request log            | dshfiles, Cursor                 | none                      | Copy; search in the URL; "Show more" pages                                                    |
| Quota                  | dshfiles (AI Accounts views)     | separate panel            | Adapt: per-account windows from `accounts.list` beside what each account cost in the window   |
| Tools                  | dshfiles                         | none                      | Adapt: operations from the trace store (`analytics.operations`): calls, failure rate, p50/p95 |
| Drill to hour/minute   | Anthropic                        | none                      | Skip now: Grain covers hours; listed as a gap                                                 |
| CSV export             | OpenAI, Anthropic                | `notre usage` / MCP       | Skip in the page: every read is a CLI and MCP tool with `--json`                              |

## What none of them do that notrecode needs

1. One read for the page (`usage.dashboard`), so the CLI, MCP and agents get the same figures the charts draw.
2. Day bars at the reader's midnight (`utcOffsetMinutes`): OpenAI is UTC only.
3. Failures recorded by the models plugin with the typed reason, not inferred from logs.
