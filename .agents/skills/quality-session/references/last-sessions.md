# Sessions run so far

One row per session, newest last. Step 1 of [SKILL.md](../SKILL.md) compares against the newest row's end revision; step 7
adds a row and moves the "next session starts at" line.

| Date       | Surface    | Host               | Report                                                   | Top findings                                                                                                                                                                                        | Fixes on `main@origin`  |
| ---------- | ---------- | ------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 2026-11-28 | CLI        | macOS              | `.tmp/qa-cli-2026-11-28.md`                              | `mao --help` in a fresh directory hid 46 generated commands; `plugins disable` → `enable` broke an installed plugin; the documented hello-plugin install died with `MODULE_NOT_FOUND`                  | `27619df13426..46f55a56a8b8` |
| 2026-11-28 | web        | macOS              | `.tmp/qa-web-2026-11-28.md`, `qa-web-shots/`             | first message with no model account dead-ended on `AgentModelMissing`; Board launcher 92 px wide in a 60 px rail; Settings › Usage blank for ~1 s on first paint                                     | `581082fdd4e9..5c6f6e96cda1` |
| 2026-11-28 | CLI + TUI  | CachyOS            | `.tmp/qa-linux-2026-11-28.md`                            | every untrusted plugin install failed (the bundle shipped no isolation runner); a failed install left a plugin neither listed nor removable; TUI overlays transparent; `?` typed a question mark       | `2c50010c272c..f46e530a5941` |
| 2026-11-28 | remote     | macOS → CachyOS    | `.tmp/qa-remote-2026-11-28.md`, `qa-remote-shots/`       | the documented `mao web servers` / `mao web open` flow had no implementation; the TUI could not reuse a pairing; `threads new --server` filed the thread under the server's own project, silently     | `339e2ef0d5cb..04a71bb7ed20` |

Ranges are anchors, not boundaries: the four sessions ran in parallel and merged interleaved, so a range also holds
neighbouring surfaces' commits (125 commits landed on that one day). Read a row as "the fixes this report produced sit
in this span".

Earlier sessions predate this skill and record no range: `.tmp/qa-cli-2026-11-26.md`, `.tmp/qa-web-2026-11-26.md`.

Next session starts at `5c6f6e96cda1` (2026-11-28 08:04): the latest landing of the four, i.e.
`jj log -r '5c6f6e96cda1..main@origin'` (21 commits at the time of writing). It is the web range's end, not the last
report written — 11 commits from these sessions landed after `04a71bb7ed20` — so anchoring on the last report
re-counts work already reported. Read the four reports' "open" rows first: they are the cheapest findings left.
