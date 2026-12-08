# The Surface council: settings screens next to the software that solved each need (r85, 2026-12-08)

Three image seats, at most three rounds, each shown the r85 forms captures next to a real product doing the same job.
GOLDEN RULE 9 needs a median ≥ 8 before a redesigned screen lands: the Surface's median stays 7 and is reported to the
owner instead (score table at the end). Seats: DeepSeek 4.1 Flash mathias and alex through
`lead-tools/briefs/flash-seat.sh … --describe` (the images described by `deepseek-v4.1-flash` and `mistral/ministral-3b`
respectively, since a text-only route describes them), GPT 6.2 Sol through `codex exec -s read-only -m gpt-6.2-sol -i …`.
Every answer is kept verbatim next to the captures in `.tmp/answers3/` (scratch; the scores and the fixes they drove are
here).

References: VS Code's Settings editor (`code.visualstudio.com/Docs/configure/settings`, its search results page) and
GitLab's scoped labels (`doc/user/project/labels.md`), both fetched 2026-12-08 and kept in `.tmp/refs/`. Linear's label
picker was the first choice; its public docs show no picker screenshot, so GitLab's scoped-label chips stood in as the
"value from a known set" reference.

## The screen (a)

Settings → search `mcp.surface`: the setting's form (Mode picker, Core and Flat clients lists). A known value renders as
a chip (name, quiet mono id, ×); every unpicked value as a one-click row; the search narrows the whole page.

## Scores, per round (a = ours, b = the reference)

| Round | What changed in ours                                             | mathias a / b | alex a / b | Sol a / b | a median |
| ----- | ---------------------------------------------------------------- | ------------- | ---------- | --------- | -------- |
| 1     | the committed screen                                             | 4–5 / 8–9     | 5–6 / 8–9  | 3–5 / 8–9 | 4.4      |
| 2     | phone ids whole, chips name-led, section `Open … →` row          | 6–7 / 8–9     | 5–8 / 8–10 | 4–7 / 8–9 | 6.4      |
| 3     | unpicked choices folded to `Add… N to choose from`, chips inline | 7–9 / 8–9     | 6–7 / 8–9  | 6–7 / 8–9 | 7.0      |

Three rounds is the brief's cap: the row is reported, not chased further.

## What the seats agreed on (and what was done)

1. **The registry wall.** All three, every round: 540 open rows drown the next setting (density 3–6). Done: the unpicked
   values now fold to one counted line (`Add… 542 to choose from`), open while the settings search narrows the setting.
2. **A phone breaking an id mid-word** (`messages.send` over three lines: "an exact identifier becomes a puzzle", Sol).
   Done: a chip leads with its name and keeps its id whole; on a phone the id sits under the name.
3. **The row the section ends with.** Nothing to copy from VS Code beyond naming the view a setting belongs to; the
   `Open … →` row stays (item 5's own brief), and Sol only asked it not to bury the next setting — which the fold does.

## What is left (the owner's call, not taken here)

1. **The setting's name above its controls** (Sol, round 3: "MCP Surface is a visible title above Mode and Core"; the
   form today says "Terse: How MCP clients see the tools…" only). A layout change of every settings row in search results.
2. **A fixed row-action gutter** for a chip's × (Sol: "the × drops to a different line when the description runs long").
3. **A shortened name per pick**, description and id quiet beneath (alex, Sol): needs a per-registry naming rule, not the
   description's first sentence.
4. **Modified/reset per row in results** (VS Code's cog). The form already offers Reset per setting and the Modified
   filter; the seats want it on the row itself.

Captures: `apps/web/artifacts/improve-r85/surface-{desktop,phone}.png` (round 3),
`apps/web/artifacts/improve-r85/settings-open-{desktop,phone}.png` (the `Open … →` row).
