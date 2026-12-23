# How should a usage page say why the prompt cache was missed? (2026-12-23)

**Answer.** One table under the cache hit chart, one row per cause, largest first: the cause in plain words with a
one-line meaning, its tokens, its share of all input tokens, and how that share moved against the previous period. The
shares add up to the miss rate the card's note states. Misses nobody explained get their own row, never a guess.

Owner, 2026-12-23: the hit rate was "slowly decreasing" and nothing on the page could say why.

## What others do

| Source                                                                                                                                                                                                          | What it shows                                                                                           | Taken                                                                                  | Left out                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Console, Analytics › Caching: "Cache miss tokens", "Missed tokens by reason", "Requests by miss reason" (seen in [a guide's screenshots](https://costcompass.cc/guides/caching/claude-cache-dashboard/)) | Tokens per reason (messages, system, tools or model changed), a bar per model, two bar charts over time | Tokens as the measure; a fixed list of named reasons; an own entry for "no comparison" | The two extra charts: the hit chart above already has the time axis; a color per reason needs a legend, a named row does not              |
| Claude Console, "Cache usage breakdown" (same guide)                                                                                                                                                            | Read ratio per model with the input split into uncached, written and read                               | Shares of input tokens, so rows compare                                                | Write amortization: it prices a cache lifetime, not a cause                                                                               |
| [Claude cache diagnostics](https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics)                                                                                                             | The first point where two requests differ; an unchanged request with few reads means the entry expired  | "Prompt changed" and "Cache expired" are separate rows because the fix differs         | The API field itself: the CLI sends the requests, not us, so the cause is worked out from the token counts and times each request reports |

## Why our list differs from the Console's

An agent thread misses mostly for reasons the Console does not list. In this installation (Opus 5.6, 2026-12-21 to 23)
new text was 4.15 points of input tokens, compaction 1.94, the first request 0.13, expiry 0.07 and a changed prompt 0.04.
A table with only the changed-prompt reasons would explain less than 1 % of the misses.

## Not settled here

1. Only Claude Code reports each request, so other agents' misses are "Not classified".
2. No screenshot of our own was compared with the live Console, only with the guide's pictures.

## Visual council (2026-12-24, one round)

Opus 7, GPT Astra 8, DeepSeek Flash 8: median 8. The same seats gave the Console's cards 6, 5 and 6.

1. **Adopted:** the note says how the whole miss rate moved, so nobody adds up the rows; "Not classified" says which
   requests it holds; its change has no good or bad color, because more of it is a gap in the reports.
2. **Kept as is:** the phone shows the share and the change without the token count, which the share already ranks.
3. **Not in this change:** the miss rate over time beside its causes, causes per model or session, what the misses cost,
   and a next step on "Cache expired" and "Prompt changed".
