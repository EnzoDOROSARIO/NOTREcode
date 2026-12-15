# What belongs in a thread's right context column, and how should it fold, resize and peek?

Owner, 2026-12-14: a background job the agent started was nowhere on screen, and the right column of floating cards is
underused. Asked: show background jobs there, find what else our plugins should put there, make the column resizable,
fold it to an icon strip whose icons float their card on hover and pin the column on click.

## 1. Outside answers (ask-rephrased, two rounds)

Claude Opus 5.5, GPT 6.2 Sol and DeepSeek 4.1 Flash, from outside the repository, no names or code. Verbatim in
[artifacts/context-column-2026-12-14](../docs/research/artifacts/context-column-2026-12-14/) (round 1 and round 2).

1. Order: Needs you, Plan, Running (subagents, background commands, dev servers), Linked work (review, questions, work
   item, checks), Changes, Where last.
2. Not cards: usage, cost, quota and context fill stay in the footer; memory notes are an inline chip. A threshold
   (context above 85 %, CI failed, a job failed) escalates into one Needs you row instead.
3. Rules: hide empty cards, fixed order, fixed row heights, one scroll surface, the strip mirrors the card order, the
   float is reachable without crossing a gap, clicking the icon pins, resize clamped 240–520 px and remembered.
4. Round 2 design scores: Opus 8, Sol 8, Flash 7.5.

## 2. References (captured pictures)

1. VS Code secondary side bar and activity bar:
   `https://code.visualstudio.com/assets/docs/configure/custom-layout/secondary-side-bar.png`,
   `…/activity-bar-top.png` (from https://code.visualstudio.com/docs/configure/custom-layout).
2. GitHub issue/PR sidebar sections: `https://docs.github.com/assets/cb-19901/images/help/issues/assignee-menu.png`.
3. dshfiles right Context column and phone Jobs facet: `~/dev/dshfiles/docs/ade-ux/phase5/context/context-desktop.png`,
   `~/dev/dshfiles/docs/ade-ux/phase6/after/02e-facet-jobs-phone.png`.
4. Linear's issue sidebar: _(recall)_ — its public docs images show lists, not the sidebar; not used in the council.

| Element                   | Best reference              | notrecode before                | Verdict                                                     |
| ------------------------- | --------------------------- | ------------------------------- | ----------------------------------------------------------- |
| Stacked titled sections   | GitHub sidebar              | cards with chevrons             | keep; titles in `fg`, not muted                             |
| Resizable side column     | VS Code secondary side bar  | fixed 320 px                    | copy: left-edge handle, 240–520, double-click resets        |
| Folded icon strip         | VS Code activity bar        | a 40 px toggle only             | copy: one icon per card, active fill, needs dot             |
| Hover float of a card     | none (VS Code has no peek)  | —                               | adapt: same card component floating, flush with the strip   |
| Background jobs           | dshfiles Jobs facet         | not shown                       | copy: running/finished rows with command and last line      |
| Phone                     | dshfiles sheet              | one-line bar + sheet            | keep                                                        |
| Usage / cost              | dshfiles Context tokens     | footer                          | skip: footer                                                |

## 3. Candidate cards from our plugins

| Card                   | Plugin              | Verdict                                      |
| ---------------------- | ------------------- | -------------------------------------------- |
| Background jobs        | delegation          | built (rank 260)                             |
| Plan                   | agent-plan          | moved up (rank 150)                          |
| Subagents              | delegation          | kept (250)                                   |
| Review, Questions, Work, Checks | reviews, agent-loop, workstream, project-checks | kept (300–500) |
| Changes                | workspace           | moved below linked work (700)                |
| Where                  | host-open           | moved last (900)                             |
| Dev servers / portals  | processes, portals  | follow-up                                    |
| PR with CI             | workspace           | follow-up (header chip today)                |
| Usage, memory notes    | usage, memory       | skip: footer and chip                        |

## 4. Visual council

1. Round 1 (Opus probe only, not a full round): our side 7 / 6 / 6. Fixed: icon active fill, 18 px glyphs, stronger
   float border and shadow, card titles in `fg`, neutral seed data.
2. Round 2 (3 seats, 3 providers, `council:check` counts): our side Opus 7 / 6 / 7 (median 7), Flash 8 / 7 / 8 (8),
   Sol 8 / 8 / 8 (8). Council median 8.
3. Left for later: a title row with pin and close on the float, a pointer from the float to its icon, a summary on the
   phone bar instead of card names.
