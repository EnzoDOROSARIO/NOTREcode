Mapping used: `a-1280.png` = dark “Background Agent” panel; `b-1280.png` = light subagent card; `a-390.png` = light phone subagent card; `b-390.png` = terminal helper list.

**Pair 1**
- `a-1280.png` — Layout 3/10, density 4/10, type 4/10, states 4/10, polish 3/10 → overall 4/10. Cramped; the code block overlaps/covers the bullet text; hierarchy is weak; “Generating…” exists but the current step/status is not clear.
- `b-1280.png` — Layout 9/10, density 8/10, type 9/10, states 8/10, polish 9/10 → overall 8/10. Clear header count/status/duration, green success check, legible step title, result line, and an explicit “Show its call” action.
- The weaker side should copy: a single compact subagent header with `count · status · duration`; per-step status icons; one primary step title; muted metadata; result on its own line; collapsible thought/planning text; code/prose in constrained expandable blocks with horizontal scroll instead of overlap.
- Ship `b-1280.png`: it makes the step, success state, duration, and result legible at a glance.
- Outside this need: the HTML/code sample content and host/model labels are data, not UI requirements.

**Pair 2**
- `a-390.png` — Layout 7/10, density 7/10, type 7/10, states 7/10, polish 8/10 → overall 7/10. Phone-readable card, but it is one row, has no status-group overview, repeats result text, and does not show running/failed structure or current step.
- `b-390.png` — Layout 9/10, density 9/10, type 8/10, states 9/10, polish 8/10 → overall 9/10. Strong status summary and grouping (`awaiting input`, `working`, `completed`), aligned durations, clear row title + action, and a visible current task.
- The weaker side should copy: top-level status counts; grouping/badging by state; row structure of `name + current action + relative time`; right-aligned durations; concise collapsed rows; explicit current-step text. Keep phone stacking and make rows/chevrons/buttons 44 px.
- Ship `b-390.png`’s list pattern: it is instantly scannable by state, then reflow it to stacked 44 px phone rows; `a-390.png` is phone-friendly but too thin as a helper list.
- Outside this need: terminal shortcut help, model/host metadata, and the command output text are not part of the helper-list UI requirement.

SCORE a-1280 4
SCORE b-1280 8
SCORE a-390 7
SCORE b-390 9
MEDIAN 7.5