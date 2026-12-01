# Sessions run so far

One row per session, newest last. Step 1 of [SKILL.md](../SKILL.md) compares against the newest row's end revision; step 7
adds a row and moves the "next session starts at" line.

| Date       | Surface    | Host               | Report                                                   | Top findings                                                                                                                                                                                        | Fixes on `main@origin`  |
| ---------- | ---------- | ------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 2026-11-28 | CLI        | macOS              | `.tmp/qa-cli-2026-11-28.md`                              | `mao --help` in a fresh directory hid 46 generated commands; `plugins disable` → `enable` broke an installed plugin; the documented hello-plugin install died with `MODULE_NOT_FOUND`                  | `27619df13426..46f55a56a8b8` |
| 2026-11-28 | web        | macOS              | `.tmp/qa-web-2026-11-28.md`, `qa-web-shots/`             | first message with no model account dead-ended on `AgentModelMissing`; Board launcher 92 px wide in a 60 px rail; Settings › Usage blank for ~1 s on first paint                                     | `581082fdd4e9..5c6f6e96cda1` |
| 2026-11-28 | CLI + TUI  | Linux            | `.tmp/qa-linux-2026-11-28.md`                            | every untrusted plugin install failed (the bundle shipped no isolation runner); a failed install left a plugin neither listed nor removable; TUI overlays transparent; `?` typed a question mark       | `2c50010c272c..f46e530a5941` |
| 2026-11-28 | remote     | macOS → Linux    | `.tmp/qa-remote-2026-11-28.md`, `qa-remote-shots/`       | the documented `mao web servers` / `mao web open` flow had no implementation; the TUI could not reuse a pairing; `threads new --server` filed the thread under the server's own project, silently     | `339e2ef0d5cb..04a71bb7ed20` |
| 2026-11-29 | web        | Linux              | `plans/work/quality-web-2026-11-29.md`, `.tmp/quality-web-2026-11-29/` | Settings' close button painted over `Open as tab` (all of it at 390, so the tap closed the dialog); `?` bound inside the lazy sheet, so the key its own table prints never opened it; 8 user-visible controls with no `page.*` command (thread row Rename/Fork/Archive/Open to the side, Share as draft, Plan, Select threads, the bell, the context popover, Hide the left sidebar) | `40c731e3..f19ea1cd` |
| 2026-11-30 | TUI        | Linux (tmux)       | `plans/work/quality-p-tui.md`                            | `mao tui` runs the thin client (`channel: 'remote'`, `place: 'local'`) and the screen registry gates on `channel`, so all eight off-plugin screens are unreachable on a fresh install (`unknown command /budgets`); a key on the empty `/triggers` and `/tasks` row answered with a decoder error or a rejected blank id | `gp29-quality-tui`: `5676129b`, `9bd9430d` (not on `main` yet) |
| 2026-12-01 | CLI        | Linux              | `plans/work/quality-cli-2026-12-01.md`                   | 9 findings at `96cb667fe1b5`: worst is turning on `tracing` — the step `mao runs inspect` prints — which makes every later boot reject the installed plugin and `mao doctor` exit 1. Open after batch M: 0 — 2 fixed on that branch, the other 7 are orders M2–M8 (findings 1, 3, 4, 5, 7, 8, 9) | `gd3-dogfood-cli`: `b9cfd9fb8`, `d056618fb` (not on `main` yet) |
| 2026-12-01 | web        | macOS              | `plans/work/quality-web-2026-12-01.md`, `.tmp/quality-web-2026-12-01/` | 8 findings at `96cb667fe1b5` (page rebuilt at `f85082508`): worst is Settings painting all 482 controls in one 113 244-character dialog. Open after batch M: 0 — 2 fixed on that branch, the other 5 are orders M9–M13 (findings 1, 2, 6, 7, 8) | `gd3-dogfood-web`: `2dc3a468f..f85082508` (not on `main` yet) |
| 2026-12-01 | TUI        | Linux (tmux)       | three fixes on `gd3-dogfood-tui`, no report filed        | three fixes on `gd3-dogfood-tui`, no report filed, so this session produced no finding and no order | `gd3-dogfood-tui`: `4357bb37b`, `790f2421b`, `ec18229c3` (not on `main` yet) |

Ranges are anchors, not boundaries: the four sessions ran in parallel and merged interleaved, so a range also holds
neighbouring surfaces' commits (over a hundred landed on that one day). Read a row as "the fixes this report produced sit
in this span".

Earlier sessions predate this skill and record no range: `.tmp/qa-cli-2026-11-26.md`, `.tmp/qa-web-2026-11-26.md`.

Next session starts at `5c6f6e96cda1` (2026-11-28 08:04): the latest landing on `main@origin` across the four 2026-11-28
sessions, i.e. `jj log -r '5c6f6e96cda1..main@origin'` (21 commits at the time of writing). It is the web range's end, not
the last report written — 11 commits from those sessions landed after `04a71bb7ed20` — so anchoring on the last report
re-counts work already reported. Read the reports' "open" rows first: they are the cheapest findings left.

The 2026-11-29 web session's fixes (`40c731e3..f19ea1cd`) sit on branch `f5-web-quality-session`, not yet on
`main@origin`, so they are not in that range yet: move this line to the newest of those commits once they land.

The three 2026-12-01 sessions' fixes sit on `gd3-dogfood-cli`, `gd3-dogfood-web` and `gd3-dogfood-tui`, none of them on
`main@origin` yet, so the anchor above stays where it is: move it to the newest landing of the three once they land.
