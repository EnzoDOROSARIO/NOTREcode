# How should an agent timeline show a burst of running commands without rows flashing in and out? (2026-12-11)

Owner, 2026-12-11: commands "flicker": each appears for half a second, then folds into "Ran N commands". Run as
`ask-rephrased` (neutral need, nothing of ours shown) with two fresh seats, then `replicate-best`, then a council.

## The neutral question (round 1)

A web timeline where a developer watches a coding agent; between short messages it runs bursts of 3–10 tool calls
(100 ms to minutes). Needed: show what runs now, keep a finished burst to one expandable summary line. Pain: each call
appears as its own row for half a second then snaps into the summary; a separate "working" line names the same command;
multi-line commands make labels and tooltips unreadable. Asked: the best products, what to copy, the calm recipe, one
idea.

## Round 1 answers (condensed to their claims)

### Seat A — Claude Opus 5.5

1. References: Claude Code web/desktop and claude.ai (one group row from the first call; the running call named in
   present tense in that row; it becomes the summary in place) _(recall)_; Cursor (grouped "Explored 3 files", edits as
   file chips) _(recall)_; GitHub Actions (fixed step list, running step tails, durations, deep links); Warp blocks
   (command header sticks while its output scrolls) _(recall)_.
2. Recipe: create the group when the first call starts; one moving line (the header); hold each label ≥ 400 ms; calls
   under 150 ms only bump counts; same height for running and summary; failures escape the fold; delete the bottom
   "working" line's command; label long commands by the agent's own description, else the first meaningful line, a
   heredoc as "Write x (heredoc, 42 lines)"; no hover tooltips for the full text.
3. Idea: promote a call running longer than ~8 s to its own line inside the group that tails its last output lines.

### Seat B — GPT-6 Luna

1. References: Codex web (one live current-step line, then "Worked for 2m 14s") _(recall)_; Cursor (group by tool
   type) _(recall)_; GitHub Actions (running step open, others closed, durations); Claude Code terminal (one key reveals
   detail) _(recall)_.
2. Recipe: the burst is one timeline object from its first call, rows are a view inside it; delay rows ~250 ms, keep
   them ≥ 400 ms; current step on the burst header, not a separate bottom line; collapse only when the next text
   arrives; keep the scroll anchor; long commands as first line cut at ~60 characters plus "+N lines"; never rely on
   tooltips.
3. Idea: the summary line is the burst's permanent identity; only the agent's next message may change the timeline's
   shape.

## Decision table

| Element                             | Reference (both seats)          | notrecode before                                  | Verdict                                                                                    |
| ----------------------------------- | ------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A running call                      | Claude Code: inside its group   | its own row, then merged into the group           | **copy**: a running call joins its burst's group from the start (`timeline.ts` groupCalls) |
| Where the current step lives        | the group's head                | a separate row, plus the live card above composer | **copy** for the timeline: "Run <command> · Ran 2 commands", pulsing icon                  |
| Same row while it settles           | both                            | row kind changed                                  | **copy**: same group key from first call to last                                           |
| Tooltip with the whole command      | none (both: never rely on tips) | the whole heredoc as a tip                        | **copy**: the tip holds 3 lines / 240 characters (`stack-card.ts`)                         |
| Bottom live card naming the command | both: drop the duplicate        | names the same command                            | **open**: the live card is being redesigned with the subagents work; proposed to drop it   |
| Minimum label time (≥ 400 ms)       | both                            | —                                                 | **deferred**                                                                               |
| Heredoc label ("+N lines")          | both                            | first line, cut by width                          | **deferred**                                                                               |
| Slow call tails its output          | seat A's idea                   | —                                                 | **proposed**                                                                               |

## Evidence

`apps/web/test/timeline-burst.system.test.ts` drives the real page through two quick commands and one held by a gate
file; screenshots in `apps/web/artifacts/timeline-burst/` (1280 and 390, running and settled).
