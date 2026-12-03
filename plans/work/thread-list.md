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
| 4   | Pinned beats done: a pinned thread marked done stays in Pinned with a check (as DSH's screenshot shows), so a pin is never lost to a fold. Snooze offers an hour and until tomorrow 09:00 (DSH's H key); Mark unread moves the reader's place back before the newest message someone else posted. | `DECIDED` |

## Slices

| Slice | State | Branch | Notes |
| ----- | ----- | ------ | ----- |
| TL1   | ✓     | `tl-1-facts` (`b7dc7b91c`) | `threads.facts` and the four plugins' finalizers; tests per plugin. |
| TL2   | ✓     | `tl-2-marks` (`e02d04870`) | `threads.mark` / `threads.marks` (pin, done, snooze until). |
| TL3   | ✓     | `tl-3-sections` (`db2224cf9`) | Sections (Pinned, Active, Idle, Done, Archived; Done and Archived folded; `?group=project` keeps the project groups, chosen in a "By state / By project" select), the two-line row (state glyph, title, "N notified", age; project avatar, activity or project, jobs, subagents), failed rows tinted with Review; facts read per page in a subscription. Missing: the workspace and host on line two (no fact carries them yet); counts are of the loaded page. |
| TL4   | ◐     | `tl-4-row-menu` (`a9591d3be`) | Hover Done (↺ on a done row) and the `⋯` menu: Pin/Unpin, Mark done/Not done, Snooze an hour / until tomorrow / Wake, Mark unread, Copy link, then Rename, Fork, Archive, Open to the side. Missing: a right-click context menu and DSH's long tail (Open in, Mute, Notify when finished, Move to group, Export). |
| TL5   | ✓     | `tl-5-project-picker` (`d6c7a0a4b`) | The project picker: "All projects ▾" over the list, a popover with a search and every project the list has shown (avatar and folder), the pick read server-side (`threads.list { project }`) and kept in the address bar (`?project=`). The filters popover is `DEFERRED` (plans/31): the three selects (sort, group by, show) already do what its presets do; its extras (Board, list settings, counts per preset) wait. |
| SB1   | ✓     | `sb-1-account-chips` (`6bec9e6a3`) | ai-accounts contributes its chips to `statusbar.items` (an island, plugin-first): one per enabled account with its initials, a bar for its fullest non-model window, the percent and the reset countdown (\"limit · 2h\" when full), every window in the tooltip; a press opens the account cards (each window's bar and reset, extra usage). Reads the recorded quota (`accounts.list`, spends nothing) at mount, every minute and on open. |
| SB2   | ✓     | `sb-2-bar` (`915e8af3f`; its commit body was lost to a `jj squash -m`: why = DSH's bar is one strip across the window, the row at the list's foot vanished with the list) | The status bar is its own shell region (`shell.statusbar`) across the window's bottom, under the main area, as DSH draws it (it sat at the thread list's foot); it wraps instead of scrolling so a chip's popover is never clipped. Next (SB3): \"N threads working\" per account and the chip menu (use for this thread, pin, move, hide). |

| SB3   | ✓     | `sb-3-working` (`d98f58d26`) | `accounts.working` joins the account each thread was last routed to (`ai_accounts_sticky`, written by every `accounts.select` with a thread, external CLI leases included) with the thread runs still going; the chip shows the count, its tooltip and card say \"Working for N threads\". The chip menu (use for this thread, pin, move, hide, short names) stays `DEFERRED`: \"use for this thread\" needs a thread account binding the router honours under every strategy, not just `sticky`. |
| SB4   | ◐     | `sb-4-cards` | DSH's chip tooltip and account cards: the chip says what is left (\"28%\", a bar of what is left, \"limit · 2h\" when spent); its tooltip lists each window as \"Weekly: 70% left · resets in 6d 7h · Wed 08:00\" and says \"In use by this thread\" for the focused thread's account (`accounts.thread`, the per-thread routing record). The cards list every account, enabled or not: a spent one tinted with Limit reached, each window's bar and reset, the reading's age, extra usage in money when the provider reports it, and the Enable toggle (`accounts.enable` / `accounts.disable`, owner-exposed). Not done: DSH's provider tabs, Open usage history and refresh in the popover's head. |

Resume here: SB5, the chip menu (use for this thread with a binding the router honours, pin, move, hide, short names).
