# Inspiration, next batch — the finding that is not in plans/15

> Versioned 2026-11-29 from the lead thread's working copy (`plans/inspiration-next.md`), read against `main@origin`
> `2ca498791a51`. The five-chunk batch cut from the same day's watchtower scan is already versioned
> ([inspiration-2026-11-29](inspiration-2026-11-29.md)); this file keeps only what that one does not say.

Status: `DECIDED` finding. The two rows below are `CANDIDATE` until the owner takes them.

## O11 — watchtower has a run kind, not a schedule

The default local database holds all three watchtower tables but **0 scans, 0 snapshots, 0 reports** (read-only
`sqlite3` against an immutable copy, no WAL present), and there is no watchtower service and no crontab entry. The last
checked-in [competition report](../COMPARISON.md) names one scan (2026-11-27): 33 source rows, 25 git heads, zero new
commits against the previous heads; DSH and seven docs-only rows have no git head at all.

What that proves: report generation works once. What it does not prove: recurring coverage, or a successful read of every
watched page. The generator also writes into a disposable database, and the built-in registers a run kind rather than a
timer.

**Missing:** a scheduler and persisted run/report receipts for the installation that is supposed to own the weekly job.

## The two rows worth taking

| # | Item and why | Source | Adopt/adapt | maocode seam | Proof to run | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **Reliable weekly due check:** one manually scanned source must not defer every stale source | maocode `2ca498791a51`, `plugins/watchtower/src/weekly.ts`; O11 above | Adapt | Existing `watchtower.weekly` `due` activity; no new scheduler | Scan A only: weekly still reports B due; a repeat skips; force still works | S |
| 2 | **Repair both directions of capability drift:** stop rebuilding shipped work, stop calling unknown evidence exclusive | maocode `2ca498791a51`, `plugins/watchtower/src/render.ts`; critique B5 | Adapt | Watchtower curated catalog and renderer; a VISION wording change | Unknown ≠ absent: shipped doctor/traces vanish from the gap list, a real browser gap stays | S |

Ranking rule from the research (kept because it decides future rows): user unblock and repeatability per executor time
(S ≤ half day, M 0.5–2 days, L >2 days), gated by the decision test in [PRINCIPLES.md](../../PRINCIPLES.md) — replaceable
plugin, typed operation on an existing seam, local/offline first with restart proof, explicit permissions, zero unused
cost with a falsifiable check.

## What stays out

1. The 24 watched repos' commit windows and the seven docs sources' release notes: local tips are not claims about
   remote freshness, and they change weekly.
2. The rejected candidates from the same pass: they belong in [plans/15](../15-inspiration.md) as rows when the owner
   decides, not in a dated snapshot.
