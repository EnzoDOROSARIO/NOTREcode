# How should a thread's header say where it sits, what it is linked to and where it runs?

Owner, 2026-12-12: notrecode's thread header has no breadcrumb. dshfiles shows `parent thread / sub-thread ⌄` with a list
of the sibling sub-threads on the last crumb, then the model and live activity; another harness shows tracker chips on
the right (Sentry `WEB-3QK8`, GitHub `#412`). The owner wants the thread › sub-thread path with a list to jump between
sub-threads, each sub-thread's provider mark and model in the crumb and in the list (like dshfiles), the things a thread
is linked to (backlog, workstream, Linear / GitHub issue, PR), and the machine it runs on, only when that is not this one.

Artifacts: [artifacts/thread-breadcrumb-2026-12-12/](artifacts/thread-breadcrumb-2026-12-12/) (`ask-rephrased/` round 1
prompt and verbatim answers, `round-2/` our default and the critiques, `refs/` the reference capture and its source,
`council/r1`–`r3` each visual round's pictures, prompt, answers and `round.json`).

## 1. References

| Product                             | What it does                                                                                                                                                                   | Source                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| dshfiles                            | Root: `Title ◌ 1 working ⌄` (the count opens the sub-thread tree). Sub-thread: `parent / child ⌄` (parent 400 muted, child 600 ink, one size, child ≤ 244 px), model after it. | `~/dev/dshfiles/plugins/@dshfiles/thread-sidebar/src/subagent-provenance/SubagentHeaderLineage.tsx`, `refs/` |
| Linear _(recall)_                   | Parent issue as a link above the title, sub-issues listed with their state; relation chips.                                                                                    | seats Opus, Sol, Flash                                                                                       |
| GitHub _(recall)_                   | Linked PRs and issues as icon + id chips (`#412`).                                                                                                                             | seats Opus, Sol, Flash                                                                                       |
| VS Code Remote _(recall)_           | One chip names where the work runs (`SSH: box-3`).                                                                                                                             | seats Opus, Sol                                                                                              |
| Finder path bar / Notion _(recall)_ | Each segment opens its siblings; deep paths fold into `…`.                                                                                                                     | seat Opus                                                                                                    |

## 2. Outside answers (ask-rephrased)

Round 1 (need only): all three seats put Linear's hierarchy, GitHub's id chips and VS Code's machine chip first. Round 2
(our default) scored Opus 7.5, Flash 8, Sol 8 and asked for: the ⌄ to list siblings and the thread's own sub-threads (Opus,
Flash), a stable reference order, the machine rule spelled out. Sol argued for always showing the machine; the owner's rule
(only when elsewhere) stands.

## 3. What was built

1. `threads.breadcrumb` (`thread.header.lead`, rank 50, pinned on a phone): a sub-thread reads `Parent / Current ⌄ ·
   model`, a root `Title · ⑂ 3 sub-threads · ◔ 1 needs you ⌄`; the list opens on an up row to the parent, then the
   sub-threads with their state glyph (the thread list's, now shared as `ThreadGlyph`), the current one checked, each with
   its maker's mark and model, then the thread's own sub-threads. Deep trees fold to `Root / … / Parent / Current`. A pick
   opens in the focused tab (`thread.open`). On a phone a back chevron goes up and the breadcrumb's title replaces the
   panel's heading. The machine chip shows `threads.facts.host`, set only when a fleet worker ran the thread.
2. `workstream.thread-work` (`thread.header.lead`, rank 60): the first work node `workstream.link` recorded, by id, `+N`
   for the rest; a press opens the Work panel on it.

## 4. Visual council

Pictures paired with dshfiles' committed root header (the owner's own reference screenshots were lost in the machine
crash). Seats one at a time.

| Round | Claude Opus | DeepSeek Flash | GPT Sol              | Median | Folded after it                                                                                                       |
| ----- | ----------- | -------------- | -------------------- | ------ | --------------------------------------------------------------------------------------------------------------------- |
| 1     | 6           | 6              | 7                    | 6      | Root title first with the count beside it; chevron on the title, model after it; wider crumbs; up row; check column   |
| 2     | 6           | 7              | 7                    | 7      | Live state in the bar; title louder than its count; no idle ring; one "Sub-threads" heading; phone count with an icon |
| 3     | 7           | 8              | failed (usage limit) | 7.5    | — (three rounds under 8: handed to the owner)                                                                         |

Every round's main remaining complaint is the repeated `default` model label: the fixture runs one placeholder model for
every thread, so the owner-requested model in the crumb and list reads as noise there; a real family shows each
sub-thread's maker mark and model.
