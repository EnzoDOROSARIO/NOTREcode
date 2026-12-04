# Queue audit, 2026-12-04: every owner ask of the last 24 h

Owner round 17, item 1: "anything asked in the last 24 h that was queued and never started?" Window: 2026-12-03 20:40 →
2026-12-04 20:40, owner rounds 10–17 (`thread-410c9f/.tmp/owner-ux-2026-12-02/r10-brief.md` … `r17-brief.md`, on the
lead's Mac). Read-only: plan rows in [web-thread-ux](web-thread-ux.md) (rounds 10–14), [web-polish-phase](web-polish-phase.md)
and the round-15/16 plans; commits from `jj log -r '::main@origin'` (main at `df9a5fd2`, 19:46) and the unlanded heads
(`mutable() ~ ::main@origin`, 20:40). Ids are short commit ids; titles are quoted where the id alone is ambiguous.

Status: **landed** (on main) · **in flight** (built on an unlanded head, or a running executor) · **queued** (planned, never
started) · **dropped** (by the owner) · **deferred** (by the lead, recorded in [plans/31](../31-deferred.md)). A row that
landed with open notes says what is left.

## 1. Rounds 10–12 (2026-12-03 21:58 → 2026-12-04 01:14)

| Ask | Status | Evidence |
| --- | --- | --- |
| r10 annotations (Annotate on selection, phone, chip in a shared slot, quotes jump back), margin markers | landed | J1 `84b98acf`, `91818591`, `58f395ac` (send annotations alone) |
| r10 goal banner, full text of cut dock rows | landed | J3 `b54ca6b7`, `4a48a9ab` |
| r10 Show all N lines; lazy older messages | landed; open: a long message with no line breaks does not fold | J2 `236d7ff8` |
| r10 timestamps plugin | landed | `745f5cb1` |
| r10 one-click undo of a turn | dropped ("idc") | web-thread-ux round 10 answers |
| r11 `@` references like dshfiles | landed, redone in r13 | K3 `99833950`; R13-D `8939bb55`, `67815198` |
| r11 model chip with effort, routes popover | landed | `8aebb4e5`, `e150437c` |
| r11 "Ran N commands", "Subagent run completed" | landed | K6 `482d1688`, `1cb0651e` |
| r11 narrower borderless sidebar, notification center, radii, WebMCP bar | landed | K1 `a3c95961`, `029f5768`, `45f2f616`, `2bd7d800` |
| r11 tweet-context port | landed (off by default, on for mao-live) | K4 `9dd9579a` |
| r11 rail `+` UX, rail folders and an organize view | landed; open: folder tiles move only from Organize, Firefox anchor untested | K5 `dc03ae81`, `ca113f8f`, `e0eea417`; M5 `6ddce2ae` |
| r11 VCS panel like dshfiles, inline confirms | landed; open: lanes through expanded details, "Rebase here" label | K2 `2bb90dac` |
| r11 borrow-UX rule in AGENTS.md | landed | `62a05dfe` |
| r12 sent message parts, image right-click menu | landed | M3 `9174428b`, `870ccfc4` |
| r12 VCS graph name, plain git | landed (plugin folder rename deferred) | M4 `085912b1`, `ffb30b59` |
| r12 ownership review, every element a slot | landed (M8 ✓); continued by r15 item 2 | `9075637c`, `7feb76a2`, `bcc340fd`, `90bd08cb`, `64d57d97`, `3cfb06d3`, `b5bdc755` |
| r12 tab spinner, reconnect bar, rail `+` scrolls | landed | M6 `afc53e05`, `723110b4`, `6872f119` |
| r12 DSH Settings look | landed, reworked in r13 | G6 `fa6801be` |
| r12 sidebar new tab, rail ×, ⌘-drag copy | landed | M5 `09cae4e1`, `6ddce2ae` |
| r12 AI accounts add flow; picker placement | landed; open: the context popover keeps the old absolute pattern | M2 `a8ca1144`, `84ede1c0` |
| r12 start a thread in any folder (t3code) | landed; open: an existing thread's folder chip is read-only | M7 `75aae694`, `48a0b990` |
| r12 dogfood session | landed (22 findings, most fixed); open #14, #19, #20, #22 | M9 `3e32f6e3`; n2 `f6694f2e`, `004cacd7`, `d15b7256`, `ec22bf4d`, `e68c0623` |

## 2. Round 13 (10:45)

| Ask | Status | Evidence |
| --- | --- | --- |
| 1 Check again pending state, no shift; Copilot server-side | landed | R13-C `1ebce5d1`, `707a9eec` |
| 2 every panel renders in every dock | landed; narrow quality continues as PP9 (queued) | R13-B `794f54d4` |
| 3 model picker freeze | landed | `0f482217` |
| 4 WebMCP bar without the 5-min timer | landed | `9ec01c09` |
| 5 theme switch shift; 6 row under the composer | landed | `1749d0ef`, `e23a864a`, `94e4e5b8`, R13-L `f714d9a0` |
| 7 rail tooltips; 9 width hairline | landed | `106f8048`, `3010fc3a` |
| 8 VCS "Jujutsu" name, head row | landed | R13-E `dc0358c3`, `ebe63090`; R13-H `1b31e0da` |
| 10 fixed headers; 11 General expanded; 14 DSH nav, ⋯ menu, ↗ | landed; open: only Agent directory has ↗ | R13-A `25a25c10`, `5bc94682`, `eef5d022` |
| 12 Settings search reload | landed, with a test over every field | `b3a10588`, `ec1c0e18` |
| 13 `@` chips like DSH's | landed | R13-D `8939bb55`, `67815198` |
| answers: VCS per thread folder, tools in the project folder, Copilot server-side | landed | `ebe63090`, `48a0b990` (M7: a thread's tools default to its folder), `707a9eec` |
| 15 land everything across the fleet | in flight: triage landed, landing is a standing task (the r15/r16 heads below are the current backlog) | R13-F `01e5c89a`, `9a6a8996` |
| left over: Running elsewhere / Others keyboard rows (R13-F2 second row) | queued; may be moot once removals R5 folds Others into Runs | web-thread-ux R13-F2 ○ |

## 3. Round 14 (15:20)

| Ask | Status | Evidence |
| --- | --- | --- |
| 1 panel header drag grip; 2 launcher tiles draggable | landed | PP1 `1be5129c`, `19574f1d` |
| 3 Settings ⋯ jump; nav rows draggable | landed | PP2 `4628e921`, `7e120424`; PP1 `c0011edb` |
| 4 maocode usable without signing in; auth in a plugin | landed | PP7 `dc458f97`, `cb126e70`, `44157faf` |
| 5 a control per schema shape, plugin-provided controls | landed in part; **queued**: `SettingControl` contribution, section audit, secret / folder / duration pickers | PP3 `851dc329`, `6fc0590a`, `3ab8d212`, `58a6cfc4` |
| 6 Harnesses and Accounts sections usable | **queued, never started** | PP4 ○ |
| 7 Activity wide and narrow; every narrow-docked panel | Activity landed; **narrow pass queued** | PP5 `cd270450`, `eed437ba`, `1c8df3f8`; PP9 ○ |
| 8 threads UI in the threads plugin | stage (a) landed; **stage (b) `thread-ui` queued** | PP8 `39eedac3`, `3ea5aa1b`; plan in web-polish-phase |
| 9 a polish phase plan for other models | landed | `ef323677`; PP6 `c9530c4a`, PP10 `bf6923fc`, PP11 `37d28af0`, `b6b96a85`, `1790809d`, PP12 `b0e82695` |
| answer: drop "edit an earlier prompt and re-run" | dropped | `b4592d3e` |

## 4. Round 15 (17:10)

| Ask | Status | Evidence |
| --- | --- | --- |
| 1 sign-in off by default on loopback | in flight (head not on main) | "feat(runtime): no sign-in for the page at this machine on a loopback bind", "feat(web): open the served page straight in at this machine"; VISION 13.16 ○ |
| 2 ownership round 2, server and every client | S2 in part landed; **S1, S3–S9 and S2's portals / accounts / elsewhere / health queued** | plan `24993608`; `5b554894` |
| 3 plugin component library; 4 slot system review | S1 landed; slot catalog both ways in flight (removals R1); **S2–S12 queued** | plan `d43da47f`; `48079d29`; head "test(web): check the slot catalog both ways" |
| 5 load only what we need, fewer fetches | L1 landed; L2–L4 in flight; **L5–L9 queued** | plan `18b2e6ac`; `d32af399`; heads "perf(transport): share identical queries in flight…", "perf(web): follow the page's web.* settings…", "perf(inbox): follow one unread inbox feed…" |
| 6 keyboard everywhere, Linear-grade | S1 landed; S1b–S4 in flight; **S5–S8 queued**; S9 remappable keys deferred (lead) | plan `2292d31f`; `73becedb`; heads "fix(web): keep Tab inside the shortcut sheet", "feat(threads): make the thread list one Tab stop…", "feat(web): / searches threads…", "feat(web): show each command's key…" |
| 7 suggestions (features, optimizations, next) | answered by the r16 additions plan; **A1–A8 queued**, three owner decisions open | `4778bd6d` |
| 8 dogfood the web UI more | **queued, never started**: the last dogfood pass is r12's (05:50) | [dogfood-2026-12-04](dogfood-2026-12-04.md) |
| 9 visual editing; WebMCP always-on, banner hideable | V1 landed; **V2–V7 queued** (V4 "point at UI" is the owner's actual ask) | plan `a4ea3c66`; `7ae73172`, `c79c4185` |
| answer: Rolldown / Schema / effect-ui findings stay notes | dropped (not filed upstream) | web-load-and-fetch "Upstream notes" |
| golden rule: any plugin or combination can be off | rule landed; matrix and first fixes in flight | `692d94d9`; heads "fix(runtime): leave out a built-in whose required built-in is turned off", "test(verification): measure every built-in turned off on every surface"; its plan (`any-plugin-off.md`) is on that head, not on main |

## 5. Round 16 (19:00)

| Ask | Status | Evidence |
| --- | --- | --- |
| 1 duplication audit, one system | plan landed; D1, D2 in flight; **D3–D10 queued** | `2334bb6e`; heads "refactor(runs): one run end-state check shared by every waiter", "refactor(runtime-contracts): one text kit…" and three follow-ups |
| 2 additions | plan landed; **A1–A8 queued** | `4778bd6d` |
| 3 removals | plan landed; R1–R3, R5, R6 and §4.1 in flight; **R7–R9 queued**; R4 contradicts round 17 (below) | `df9a5fd2`; heads "refactor(webmcp): drop the after alias…", "refactor(compute): delete the compute-boatdev stub", "refactor(runs): fold the Other agents panel into Runs…", "test(verification): every periodic check names a ledger row…" |
| subagents on the Claude account with quota | landed (routing, no repo change) | r16 brief |

**Conflict:** the removals head carries "chore(chat): delete the unloadable chat-bridge and chat-discord fragments" (R4).
Round 17 item 0 says keep them: that revision must be abandoned before the stack lands (lead told, 2026-12-04 20:50).

## 6. Round 17 (20:30)

| Ask | Status | Evidence |
| --- | --- | --- |
| 0 golden rule "one concern, one system"; chat bridge a MUST | in flight (this audit's parent revision) | AGENTS.md golden rule 15, PRINCIPLES Engineering 10, VISION 1.32 and 6.24, plans/31 "Chat-platform bots", chat-bots status |
| 1 this audit | in flight (this revision) | this file |
| 2 tooltip delay; 3 "This machine" popover at top-left; 5 model picker shift, focus, toggle, click-away; 6 ARIA pass; 7 smaller `+` menu | in flight ⚠ assignment read from the workspace name `agent-web-ux-r17-popovers`, not from its brief | r17-wave executors |
| 4 where / branch combobox | in flight ⚠ same caveat (`agent-web-ux-r17-combobox`) | r17-wave |
| 9 command palette like dshfiles' / Linear's | in flight ⚠ (`agent-web-ux-r17-palette`) | r17-wave |
| 10 Agents panel; 11 agent profiles and evals | in flight ⚠ (`agent-web-ux-r17-agents`); item 11 asks research and a lead check before building | r17-wave |
| 12 Settings sections (Past sessions, Secrets, Skills…) | in flight ⚠ (`agent-web-ux-r17-settings`); overlaps PP3 rest and PP4 | r17-wave |
| 8 a preconfigured agent from a thread's first message | ⚠ no workspace named for it; may sit with r17-agents | — |
| 13 read the chat while typing on a small screen | ⚠ no workspace named for it | — |

## 7. Never started, ranked by owner value

Value: how often the owner asked, how much daily use it unlocks, and whether something else waits on it.

| Rank | Work | Asked | Why this rank | Plan |
| --- | --- | --- | --- | --- |
| 1 | Settings sections as real panels: PP4 Harnesses / Accounts, PP3 rest (`SettingControl`, section audit, secret / folder / duration pickers) | r12.6, r13.14, r14.5–6, r17.12 | asked four rounds running; r17-settings touches it, so brief it with PP3/PP4 or it stays half-done | [web-polish-phase](web-polish-phase.md) PP3, PP4 |
| 2 | Dogfood the web UI again, plus r12's open findings #14, #19, #20, #22 | r12.10, r15.8 | cheapest way to catch what rounds 13–17 broke; nobody has driven the app end to end since 05:50 | [dogfood-2026-12-04](dogfood-2026-12-04.md) |
| 3 | Visual editing V2–V5 (find the owner's tab, source manifest, point at UI, element annotations) | r15.9 ("quite important") | the stated point of WebMCP; V1 alone gives no editing | [visual-editing](visual-editing.md) |
| 4 | Narrow-dock pass PP9 | r13.2, r14.7 | every panel can dock narrow; overflow is fixed, density is not | [web-polish-phase](web-polish-phase.md) PP9 |
| 5 | Terminal panel (DSH gap rank 1, DECIDED) and viewed files in review (rank 2, S) | r13 DSH comparison | the one DSH panel used all day; viewed files is a day's work | [dsh-gap-2026-12-04](dsh-gap-2026-12-04.md) |
| 6 | Ownership round 2: S1 exposure catalog out of mcp, then S3–S9 | r15.2 | S1 also blocks golden rule 1 (turning mcp off drops every channel's catalog) | [ownership-round-2](ownership-round-2.md) |
| 7 | Duplicates D3–D10 | r16.1, now golden rule 15 | the rule makes each pair a standing violation; D3 (error hints) and D4 (process runner) are half a day each | [unify-duplicates](unify-duplicates.md) |
| 8 | Keyboard S5–S8 (sheet from bindings, pane keys and skip link, board focus, Escape stack) | r15.6 | S2–S4 cover the daily path; these finish it | [web-keyboard-and-navigation](web-keyboard-and-navigation.md) |
| 9 | Threads UI stage (b): `thread-ui` owns the `thread` kind | r14.8 | biggest ownership gap left in the web; shrinks the entry chunk; large | [web-polish-phase](web-polish-phase.md) PP8 |
| 10 | UI kit S2–S12 | r15.3–4 | plugin authors' cost; S2 + S5 make "a component in a slot in 10 lines" true | [plugin-ui-kit-and-slots](plugin-ui-kit-and-slots.md) |
| 11 | Additions A1–A8 (menus, path openers, plugin keys, project scripts…) | r15.7, r16.2 | needs three owner answers first (§5 of the plan) | [additions-2026-12-04](additions-2026-12-04.md) |
| 12 | Web load L5–L9 | r15.5 | L2–L4 take the measured duplicates; the rest is smaller | [web-load-and-fetch](web-load-and-fetch.md) |
| 13 | Removals R7–R9; PP11 leftovers (live theme repaint, open in tab, copy HTML); R13-F2 keyboard rows | r16.3, r14, r13 | small or possibly moot | the plans named |
| — | Chat bridge CB1–CB4 | r17.0 (MUST) | blocked on a test Discord account, not unranked | [chat-bots](chat-bots.md) |

## 8. Found while auditing

1. VISION 10.104–106 (typing never reloads, VCS graph per folder, WebMCP pairing without countdown) still read ○ though
   `ec1c0e18`, `ebe63090` and `9ec01c09` landed them; the lead owns VISION status.
2. `any-plugin-off.md` is named by the r16 briefs but is only on the in-flight plugin-off head; the additions and removals
   plans say it does not exist.
3. web-thread-ux's R13-F row still reads ○ though its triage landed.
