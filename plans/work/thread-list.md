# DSH thread list and status bar (web)

Owner brief `thread-410c9f/.tmp/owner-ux-2026-12-02/brief.md`, "Owner, 2026-12-03 00:30" (screenshots `r2-img2..12`):
after the thread view reached DSH parity (`plans/work/web-thread-ux.md`, parity review), replicate DSH's thread list,
then the bottom status bar. VISION §10 items 69 and 70. Golden rules hold: every fact a row shows is an operation's
result that the owning plugin contributes, every action is a page command, every region a slot, phone first.

## Design

| #   | Decision | Status |
| --- | -------- | ------ |
| 1   | A row's facts come from one batched read, `threads.facts { threads }`: the threads plugin answers unread (the reader's place, `threads.seen`) and each plugin fills its own part in a `finalize` selected by id (agent-loop: state and activity line; inbox: notified; processes: jobs; delegation: subagents), so the list costs one call per page, not one per row and plugin. | `DECIDED` |
| 2   | Pin, done and snooze are a reader's own marks (`threads.mark`), like the reader's place: per participant, never another's. Done is a mark, not an archive; a new message from someone else clears it. | `DECIDED` |
| 3   | Sections: Pinned (marked), Active (a turn runs or waits), Idle, Done (marked), Archived; each collapsible with its count, the open state in the URL like the list's other filters. | `DECIDED` |

## Slices

| Slice | State | Branch | Notes |
| ----- | ----- | ------ | ----- |
| TL1   | ✓     | `tl-1-facts` (`b7dc7b91c`) | `threads.facts` and the four plugins' finalizers; tests per plugin. |
| TL2   | ✓     | `tl-2-marks` (`e02d04870`) | `threads.mark` / `threads.marks` (pin, done, snooze until). |
| TL3   | ◐     | `tl-3-sections` | Sections (Pinned, Active, Idle, Done, Archived; Done and Archived folded; `?group=project` keeps the project groups, chosen in a "By state / By project" select), the two-line row (state glyph, title, "N notified", age; project avatar, activity or project, jobs, subagents), failed rows tinted with Review; facts read per page in a subscription. Missing: the workspace and host on line two (no fact carries them yet); counts are of the loaded page. |
| TL4   | ○     | `tl-4-row-menu` | Hover Done and `…`; the context menu (Pin, Done, Snooze, Rename, Copy link, Mark unread, Archive); page commands for each. |
| TL5   | ○     | `tl-5-pickers` | The project picker with search; the filters popover (presets with counts). |
| SB1…  | ○     | `sb-*` | The status bar (brief item 2), planned once TL5 lands. |

Resume here: TL4 (hover Done and the row menu).
