---
name: replicate-best
description: Build a feature by finding the software that already solved it best, studying exactly how, and replicating it in maocode before adding anything of our own. Research the products with the best UX for that need, whoever makes them, write down what each does with screenshots and measurements, pick what to copy, build it, and compare side by side until it holds up. Use for every new panel, page, dashboard, flow or redesign, and whenever the owner says "look at existing software", "replicate", "get inspired" or "this is bad".
---

# Replicate the best

The owner's standing rule: never invent a UI that good software already solved. Most rejected work this project
had skipped this step; the work that landed first time had done it.

## 1. Find the references (before any code)

1. Pick the two to four products with the best UX for this exact need, or whose interface adapts well to it,
   whoever makes them. No source gets priority: DSH and dshfiles are candidates like any other.
2. Prefer the leaders of that category over generic UX darlings. Examples:
   1. board, issues, triage: Linear (then Jira, Height, Plane);
   2. command palette: Raycast, VS Code, Linear;
   3. host performance: Activity Monitor, btop, htop, Stats, Grafana node dashboards;
   4. fleet of machines: Tailscale admin, Coder, Fly.io, Vercel, Buildkite agents;
   5. usage and cost: dshfiles Usage, OpenAI and Anthropic consoles, Vercel usage;
   6. marketplace and onboarding: VS Code Marketplace, Raycast Store, Obsidian plugins, Linear onboarding;
   7. inspector: Chrome and Firefox devtools, React DevTools, Figma Dev Mode.
3. Use real sources: official docs, changelogs, screenshots, the product itself when you can reach it. Cite URLs.
   Mark anything recalled rather than seen as _(recall)_ (golden rule 19).

## 2. Study precisely

Write `docs/research/<topic>-<date>.md` (indexed in `docs/research/README.md`):

1. For each reference: the screen's anatomy (regions, hierarchy), measurements (row height, paddings, radii, type
   sizes), states (empty, loading, error, huge, narrow, phone), interactions (keys, hover, drag, undo), and what
   data it shows.
2. A table: element → which product does it best → what maocode does today → verdict (copy, adapt, skip, and why).
3. What none of them do that maocode needs, kept short.

## 3. Build the replica first

1. Copy the chosen structure faithfully: same regions, same density, same interactions. Adapt only where
   maocode's rules require it (plugins, operations on every channel, typed page commands, phone 390 px, 44 px
   targets, DSH's small radii).
2. Reuse what maocode already has instead of a second copy (golden rule 15): the thread composer, the Settings
   renderer, the kit Popover and Menu, the shared Markdown renderer, `TextKit.age`.
3. Name the references and what you took in each revision description.

## 4. Compare side by side

1. Seed realistic data (never an empty scratch screen for a proof).
2. Screenshot maocode at 1280 and 390 next to the reference screenshots, look at both, list every visible gap,
   fix, repeat until the remaining gaps are deliberate.
3. Check the hard states: empty, one item, hundreds, very long text, narrow dock, phone, keyboard only.

## 5. Report

The research doc path, the side-by-side screenshots, the gaps closed, the gaps left with their reason, and what
was tried and dropped.

## Red flags

1. A panel that only lists raw data (ids, operation names, JSON) with no task it helps finish.
2. A form that asks a person for an opaque id with no picker.
3. A panel openable where its data cannot exist (a thread-scoped panel with no thread).
4. Anything you built without opening the reference first.
