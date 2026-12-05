# An operation's plan as a node view (2026-12-05)

The owner asked for a second way to read an operation's plan in the Operations panel, in addition to its phase table
(Phase, Contribution, Placed by, winning implementation): a visual node view easy to read, like n8n, Node-RED,
Temporal/Inngest step graphs, Unreal blueprints or the GitHub Actions graph. He decided the shape: a Table | Graph
toggle per operation, phases as columns, contributions as nodes, the verdict combine shown, the winner highlighted, a
node opens its plugin, and a phone falls back to a vertical flow. This note records the `ask-rephrased` rounds that
settled the details inside that shape.

## Current state (looked at by the asker)

The owner's screenshot (`r30-img2.webp`, Operations › agent): `agent.children` opens to "Generation 4 · 2 steps" and a
three-column table (`admit members/admit-agent.children` "unordered: verdicts combine as Deny > Ask > Defer > Allow";
`impl delegation/threads` "winner"), then "Winning implementation: delegation/threads". `agent.context.inject` has four
rows (admit, impl, two finalize with `band:default, tie:authority,id`).

What a person does with it: find out what runs when the operation is called, and who to blame or disable. What goes
wrong: the table reads as a flat list. The order between phases is implicit (the phase names must be known), the
guard's combine rule is repeated in the "Placed by" cell of every guard, the winner is a cell value ("winner") and a
footer line, shadowed and skipped contributions are sentences under the table, and nothing leads to the plugin.

## Neutral description sent (round 1, no default)

> A developer works with a system where one function call (say `save document`) can be extended by many
> independently-installed plugins. For one such function, the system can report its resolved pipeline for a given
> caller: the stages it goes through in a fixed order (gatekeepers that may refuse the call; preparers that may
> rewrite the input; wrappers that run around the core; the single core implementation; finishers that may rewrite the
> result; watchers that only observe). Several plugins can contribute to the same stage; inside a stage they are
> ordered by declared rules (priority band, before/after another, tie-break by authority then id), and the system can
> say for each why it sits where it is. Gatekeepers are unordered: all run and their verdicts combine with a fixed
> precedence (deny beats ask beats defer beats allow). Several plugins may offer a core implementation; exactly one
> wins and the others are shadowed, each with the reason it lost. Some contributions are skipped for this caller.
>
> The developer wants to see, for one call, at a glance: which hooks run, in what order, which one wins the core slot,
> which ones can block the call, and which plugin each piece belongs to (and get to that plugin quickly). 1–15
> contributions, most 1–4. Inline under the function's row in a searchable list of ~900 functions, desktop (~880 px)
> and phone (390 px, touch, 44 px targets), keyboard-only. Read-only. A plain table of the same data already exists;
> the new view comes in addition, so it should add what a table cannot.

Asked: the 2–4 best products, what to copy and skip, the usual way to make it good, one idea we would not think of.

## Round 1 answers, as they came (summarised faithfully; product details are the agents' recall)

### Claude Opus 5.5 (agent `opus`, fresh, no repository)

1. References: Chrome DevTools Styles/Computed (winner in full, losers struck through and greyed, `file:line` link per
   candidate); GitHub Actions / GitLab CI pipeline graphs (stage headers, status glyphs, skipped jobs stay visible with
   their reason, a job click jumps to its source); trace waterfalls (Honeycomb, Jaeger, Datadog: a wrapper reads as
   nesting); DevTools Network › Timing (fixed phases as a narrow labelled list that fits 390 px).
2. Copy: strike-through plus muted colour for shadowed cores, the loss reason inline in small mono, a source link at
   the right of every row; stage headers, one status glyph per row, skipped rows kept in place, dimmed, with the
   reason; nesting for wrappers. Skip: horizontal stage columns and dependency edges ("they break at 390 px and the
   order inside each stage is already linear"), durations and bars.
3. Build: one vertical list in execution order, 32 px rows (44 px phone); 11 px muted stage headers, empty stages
   hidden; gatekeepers grouped without numbers, the header carrying `can deny · deny > ask > defer > allow`; an index
   for ordered stages and the placement reason as a second line; wrappers indent 12 px with a 1 px rule; the core with
   a 2 px accent border and a star, shadowed cores collapsed as `+2 shadowed`; skipped rows at 50 % opacity with the
   reason; watchers with an eye glyph and no index; `role="tree"` keyboard (↑↓, →, Enter opens the plugin, Esc).
4. Idea: a six-cell stage strip on each collapsed function row (filled when the stage has contributions, red when a
   guard can deny) so the 900-row list shows "can be blocked" or "contested core" without opening anything; and a
   plugin chip that filters the list to everything that plugin touches.

### DeepSeek V4.1 Flash (agent `dsh` route `opencode-go-alex/deepseek-v4.1-flash`, fresh)

1. References: Chrome DevTools Styles/Computed (one winner, struck-through losers with the reason, jump to source);
   ESLint Config Inspector (the resolved config for one file as an ordered list, provenance and "why here" per entry);
   GitLab CI / GitHub Actions run view (stage rails, greyed skipped jobs with the rule that skipped them). Rejected n8n
   and trace waterfalls: canvas and time axis "poison 390 px and keyboard".
2. Copy: strike-through loser, one-line reason, jump to source; ordered resolved list with a provenance chip and a
   "why here" expander; stage rail with counts, greyed skipped with the reason, a marked winner. Skip DAG canvas,
   zoom/pan, animated edges, raw JSON trees.
3. Build: a 32 px header strip `4 run · 2 can block · core: fs-store · 3 skipped`; a 24 px left rail with a glyph per
   stage; rows `rail | name | plugin | why`, reason always visible (no hover-only); 11 px uppercase stage headers with
   counts; guards as a set with the combine rule printed once and the deciding verdict bold; the core with a 2 px accent
   bar and losers under `3 shadowed ▸` with inline reasons; skipped in a separate trailing group ("mixing them corrupts
   the order reading"); roving tabindex; phone two-line rows, sticky stage headers, no horizontal scroll.
4. Idea: a diff mode — two functions or two configuration generations side by side, rows coloured added / removed /
   moved.

Both converged on: DevTools' winner-and-struck-losers, CI's visible skipped-with-reason, the combine rule printed once,
an always-visible placement reason, and a vertical list. Both advised against horizontal columns, which the owner
already decided; round 2 named that decision.

## Round 2: the default, labelled with what the owner decided

Sent to the same two agents with their round-1 answer: the owner's decisions (Table | Graph per operation, phases as
columns, a node per contribution, the combine rule shown, the winner highlighted, a node opens its plugin, a vertical
flow on a phone) as not up for debate, then the asker's default inside them: only the phases that have contributions,
a connector between columns, a header with the phase and its count, a card per contribution (6 px radius, name in mono,
plugin, order number, placement reason), the guards' combine rule as a footer and a "can block" marker, the winner with
a 2 px accent border and a `wins` tag with the shadowed ones under it struck through, skipped ones in a trailing
column, the whole card a button that opens the plugin, columns stacked below 480 px, the graph's code loaded on first
use.

### Claude Opus 5.5

1. Changes, by impact: keep skipped nodes in the phase they would have run in; order wrappers outermost first and draw
   a two-way connector between them and the implementation (they run around it, not before it); collapse shadowed
   implementations behind `+N shadowed`; one tab stop for the whole graph with arrow keys (←→ phases, ↑↓ within);
   switch to the vertical flow on the panel's width (container query), not the window's; the combine rule in the guard
   column's header, not a footer, and drop the separate "can block" marker; the placement reason on one truncated line
   with the full text on hover; keep the Table | Graph choice in the URL.
2. Dropped from round 1: a vertical list everywhere, `role="tree"`. Kept: skipped in place, collapsed shadowed,
   nesting for wrappers, a stage strip on collapsed rows, a plugin chip that filters the list, a source link per card.

### DeepSeek V4.1 Flash

1. Changes, by impact: keep empty phases as dim columns so every operation has the same shape; connectors as one rail
   per column boundary, not per node; collapse shadowed under the winner; cards with name and plugin only, order and
   reason on expand or hover; the role and count merged in the header, one column accent instead of per-node badges;
   one tab stop per column with arrows inside; render from the data the table already fetched, the choice in the URL;
   on a phone, a rule between sections instead of down arrows.
2. Dropped from round 1: the row grid as the main shape, the left glyph rail, sticky headers on desktop, strike plus
   dim on losers. Kept: a one-line verdict strip above the graph, a fixed reason vocabulary, diff mode.

## Decision (built 2026-12-05)

| Element                                                                                                                      | Taken from                             | Verdict                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Phases as columns in call order, a card per contribution, a connector between columns                                        | Owner (GitHub Actions run graph)       | copy                                                                                                                                                               |
| Only phases with contributions get a column                                                                                  | asker, Opus R1                         | adopt; DeepSeek R2 wanted all six (same shape everywhere), dissent recorded: most plans have 2–3 phases and six columns of 880 px would scroll for every one       |
| Combine rule under the guard column's header, not a footer; no per-card "can block" badge, one warning stripe on guard cards | Opus R2, DeepSeek R2                   | adopt; the rule shows as `Deny > Ask > Defer > Allow`, the kernel's sentence on hover                                                                              |
| Winner with a 2 px accent border and `wins`; shadowed collapsed behind `+N shadowed`, struck through with why they lost      | Chrome DevTools Styles (both), both R2 | adopt                                                                                                                                                              |
| Wrappers numbered outermost first, `⇄` between Around and Impl (`⇅` stacked)                                                 | Opus R2 (trace waterfalls)             | adopt                                                                                                                                                              |
| Skipped in their phase                                                                                                       | Opus R2                                | skip: `operations.explain` reports a skipped contribution without its phase; they stay in a trailing dashed Skipped column, as CI graphs keep skipped jobs visible |
| Placement reason on one truncated line, full on hover                                                                        | Opus R2; DeepSeek wanted it hidden     | adopt Opus                                                                                                                                                         |
| Role word per column                                                                                                         | asker                                  | tooltip only (the owner's no-secondary-labels rule; Opus R2 asked the same)                                                                                        |
| One tab stop, arrow keys across and within columns, ↑↓ through every card when stacked, Home/End, Enter opens the plugin     | both R2                                | adopt                                                                                                                                                              |
| Vertical flow by the panel's width (container query at 520 px), not the window's                                             | Opus R2                                | adopt                                                                                                                                                              |
| The Table or Graph choice in the URL                                                                                         | both R2                                | skip for now: the panel is a sandboxed frame with no address bar of its own; the choice is per operation, in the frame                                             |
| Stage strip on collapsed rows, plugin-chip filter, diff mode, verdict summary strip                                          | Opus R1/R2, DeepSeek R1/R2             | deferred, not asked for                                                                                                                                            |
| A card opens its plugin                                                                                                      | owner                                  | the frame sends `mao.open { kind: 'plugin', params: { plugin } }`, the panel's `OpenPanel`, beside the Operations panel                                            |
| Graph code lazy                                                                                                              | asker                                  | `operations-graph.js` is fetched the first time Graph is picked; the table and the panel's first load fetch nothing more                                           |

Screenshots: `apps/web/artifacts/operations-graph-desktop.png` (1280) and `operations-graph-phone.png` (390), from
`apps/web/test/operations-graph.system.test.ts` with a nine-step plan.
