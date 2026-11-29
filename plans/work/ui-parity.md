> Status (2026-11-27): **Partly landed**. W0–W3 and T0–T2 (island registry, named web views, screens and question card): slowqxpu, myvnuukk, opoynvyw, rwqkkxtu, lxytlmrk, lymmuluo, ylykxvqw; W4/W5/T3 not confirmed complete.

# Plan: UI parity — what the CLI (or MCP) can do that the web UI and the TUI cannot

Planner: p-ui-parity (Claude Opus), 2026-11-26. Base `main@origin` `e769c52a` (main is now `eeabb4d9`, +3 commits in
activity/served login; nothing below depends on them). Planner workspace `agent-p-ui-parity` (removed at the end).
Executors: DeepSeek Flash with `.agents/skills/plan-and-delegate/references/executor-brief.md` (11 rules), workspace
`node tooling/agent-workspace/main.ts <name>`, then `pnpm install --offline --frozen-lockfile`.

## 1. Goal and evidence

User: list every capability only the CLI/MCP has that the web UI should have, and make the TUI do the important CLI
things. Golden rule 3 already makes every exposed operation a web palette action and a TUI palette/`/slash` entry, so the
gap is **views**: a capability reachable only as a generated JSON form + text result (`palette-only`, P) is not a UI.

| Measured (scratch home, scripted model)                                                       | Result                                                              |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `node apps/cli/src/main.ts ops list --json` (registry, default plugins)                       | 285 contracts; `rg "id: '…'"` over plugins/packages: 606 op ids     |
| `mao ops run tools.list '{}'` in a scratch project                                            | **335 exposed operations** = web palette actions = TUI palette rows |
| exposed ops whose contract a web view / plugin `ui/` module calls (name match, script in §7)  | **99 / 335 (30 %)**; 236 reachable only through the palette         |
| same for `apps/tui/src`                                                                       | **21 / 335 (6 %)**; 314 palette-only                                |
| `apps/cli/src/command-table.ts`                                                               | 123 hand-written paths: 27 `local` (no operation), 4 any-operation  |
| `verification/src/scratch/main.ts up` + `shot --select '#open-settings'` (desktop)            | Settings tabs: General, Plugins, Usage, Traces, Budgets, Profile, Leftovers, Members, Secrets… — the strip already overflows at 1280 px |
| `mao tui` in a pty on the same home, `ctrl+k`                                                 | palette: 7 TUI actions + every exposed op as a raw row; no screen beyond threads/timeline/inbox/approval/review |

Not exposed by default (so not even palette): `traces.*`, `runs.inspect`, `devices.*`, `capabilities.*`, `fleet.*`,
`compute.*`, `tests.*`, `processes.follow` (stream), `installation.info`, `relay.status`, `server.info`.

## 2. Counts (64 user capabilities; drafts and pure-CLI channels — `repl`, `acp`, `mcp serve`, `completions`,
`ops run/watch`, `page call` — excluded as "the CLI is the channel")

| Surface | view (incl. partial ◐) | palette-only | none                                                 |
| ------- | ---------------------- | ------------ | ---------------------------------------------------- |
| Web     | 32                     | 22           | 10                                                   |
| TUI     | 8                      | 42           | 14                                                   |
| Both    | **CLI-only (none on web and TUI): 10**, of which 3 are in flight (Activity, team space, served UI) |

## 3. Inventory (CLI ✓ for every row). V = view, ◐ = partial view, P = palette-only, — = none.
Value: H/M/L (frequency × importance). Effort: S (≤1 file+test) / M (2–3 files) / L. ⟳ = in flight elsewhere.

| #  | Capability (ops / `mao` command)                                            | Web | TUI | Val | Eff | Note                              |
| -- | --------------------------------------------------------------------------- | --- | --- | --- | --- | --------------------------------- |
| 1  | Turn: send, steer, interrupt, approve/reject (`chat`, `threads send/steer`) | V   | V   | H   | —   | covered                           |
| 2  | Threads list/search/new/open/tail                                           | V   | V   | H   | —   | covered                           |
| 3  | Thread archive/unarchive/rename/purge (`threads.*`, sessions archive)       | V   | ◐   | H   | S   | web: row menu rename/Archive/Restore, an Archived filter and the undo toast; TUI: `r`/`a`/`u` on the cursor row, `v` lists the archived ones; purge stays a palette row |
| 4  | Branches: tree/fork/diff/handoff                                            | V   | P   | M   | M   | TUI `/tree` → raw result          |
| 5  | Context, compact, plan mode (`agent.context/mode`, `context.compact`)       | V   | ◐   | M   | S   | TUI status line only              |
| 6  | Review gate (`review list/comment`, `reviews.*`)                            | V   | V   | H   | —   | covered                           |
| 7  | Agent questions (`questions.answer`)                                        | V   | P   | H   | M   | **TUI run blocks, no card**       |
| 8  | Todos / plan steps (`todos.get`, `agent.plan.approve`)                      | V   | P   | M   | S   |                                   |
| 9  | Goals pause/resume/complete                                                 | V   | ◐   | M   | S   | TUI: `/goal pause\|resume`; no complete |
| 10 | Inbox (`inbox`, `inbox read`)                                               | V   | V   | H   | —   | covered                           |
| 11 | Wake / triggers (`wake`, `triggers.*`, `triggers run`)                      | ◐   | P   | M   | M   | web: wake menu creates; Settings › Triggers lists, switches, history; Fire/Remove open |
| 12 | Checkpoints / rewind (`checkpoints rewind`)                                 | P   | P   | H   | M   |                                   |
| 13 | Agent & model pick; agent presets                                           | V   | ◐   | H   | S   | TUI: presets P                    |
| 14 | Approval mode ask/auto (`approvals.setMode`)                                | P   | P   | H   | S   | REPL has it                       |
| 15 | Usage (`usage report`)                                                      | V   | P   | M   | S   |                                   |
| 16 | Budgets status/set/override/resume                                          | V   | ◐   | M   | S   | TUI: % in status bar              |
| 17 | Traces / run inspect                                                        | V   | —   | M   | M   | ops not exposed                   |
| 18 | Decisions (`decisions`)                                                     | P   | P   | M   | S   | maybe a kind of ⟳ Activity        |
| 19 | Activity timeline (`activity.*`)                                            | —   | —   | H   | —   | ⟳ activity-log                    |
| 20 | Processes & logs (`processes logs`, `processes.*`)                          | P   | P   | H   | M   | follow = CLI-only stream          |
| 21 | Server clients / history                                                    | V   | P   | M   | —   | ⟳ Clients panel (landed)          |
| 22 | Presence (who watches)                                                      | V   | —   | L   | S   |                                   |
| 23 | Health + doctor (`health.*`, `installation.doctor`)                         | P   | P   | M   | S   |                                   |
| 24 | Setup checklist (`setup`, `onboarding.*`)                                   | V   | —   | H   | S   | ⟳ onboarding (TUI notice)         |
| 25 | Accounts (`accounts.*`)                                                     | P   | ◐   | H   | M   | TUI `/accounts`: `s` checks the highlighted sign-in, `r` re-reads the quota and redraws; add/remove/enable stay palette rows; ⟳ Settings › Accounts (web) |
| 26 | Config get/set/diff/import/export/search                                    | V   | P   | M   | —   |                                   |
| 27 | Config profiles (`profiles.*`)                                              | V   | P   | L   | S   |                                   |
| 28 | Plugins manage / versions / revert (`plugins *`)                            | V   | P   | M   | S   |                                   |
| 29 | Packs (`packs *`)                                                           | V   | P   | L   | S   |                                   |
| 30 | Skills (`skills show`, `skills.*`)                                          | P   | P   | M   | M   |                                   |
| 31 | Memory (`memory note`, `memory.*`)                                          | P   | P   | M   | M   |                                   |
| 32 | Instructions resolved for this project (`instructions.*`)                   | P   | P   | M   | S   |                                   |
| 33 | MCP servers (`mcp add`, `mcp.servers.*`)                                    | P   | P   | M   | M   |                                   |
| 34 | Trust (`trust`)                                                             | V   | P   | M   | —   | web: onboarding step              |
| 35 | Secrets (`secrets.list`)                                                    | V   | P   | L   | —   |                                   |
| 36 | Leftovers                                                                   | V   | P   | L   | —   |                                   |
| 37 | Backup / restore (`installation.backup/restore*`)                           | P   | P   | M   | S   |                                   |
| 38 | Models limits / recommend / catalog refresh                                 | P   | P   | M   | S   | list is in the picker             |
| 39 | Web logins for agent browsing (`web.login/sessions/revoke`)                 | P   | P   | L   | S   |                                   |
| 40 | Workspaces list/create/diff/integrate/remove (`workspaces *`)               | P   | P   | H   | M   |                                   |
| 41 | Backlog                                                                     | V   | P   | M   | M   | web: sheet + panel                |
| 42 | Plugin panels: tasks, agent mail, compositions                              | V   | P   | L   | —   |                                   |
| 43 | Envelopes (`envelopes list`)                                                | P   | P   | L   | S   |                                   |
| 44 | Past sessions import/search (`sessions enable`, `sessions.*`)               | P   | P   | M   | M   |                                   |
| 45 | Tests (`tests run`)                                                         | —   | —   | L   | M   | not exposed; checks card exists   |
| 46 | Watchtower                                                                  | P   | P   | L   | S   |                                   |
| 47 | Code intel                                                                  | P   | P   | L   | —   | agent-facing                      |
| 48 | Self-improve proposals                                                      | P   | P   | M   | S   |                                   |
| 49 | Members / orgs                                                              | V   | P   | M   | —   | ⟳ team space                      |
| 50 | Participant names/avatars (`participants.*`)                                | P   | P   | M   | —   | ⟳ profiles                        |
| 51 | Invite / share a thread (`threads.share`)                                   | P   | P   | H   | —   | ⟳ Invite flow                     |
| 52 | Pair / join / devices / relay (`pair`, `join`, `devices *`, `relay status`) | ◐   | —   | M   | M   | ⟳ served UI login                 |
| 53 | Federation id / share / accept, team feed                                   | —   | —   | M   | L   | ⟳ team space                      |
| 54 | get-help / assist                                                           | —   | —   | M   | L   | CLI-only                          |
| 55 | Fleet / compute / worker                                                    | —   | —   | L   | L   | CLI-only                          |
| 56 | `server run/status/stop/restart/reload/unload`                              | —   | —   | M   | M   | CLI-only; web: one status dot     |
| 57 | `serve` (served web UI + login links)                                       | —   | —   | H   | —   | ⟳ serve-web                       |
| 58 | `lkg *`, `upgrade`                                                          | —   | —   | L   | M   | CLI-only by design (works when the build is broken) |
| 59 | `guide` (docs chapters)                                                     | —   | —   | M   | S   | CLI-only                          |
| 60 | `identity`, `federation id`                                                 | —   | —   | L   | S   | `installation.info` not exposed   |
| 61 | `ops describe/explain` (`operations.explain`)                               | P   | P   | L   | —   | dev tool                          |
| 62 | Delegated children (`agent.children`)                                       | ◐   | P   | M   | S   |                                   |
| 63 | Status (`status`: runtime, trust, inbox counts)                             | ◐   | ◐   | M   | S   |                                   |
| 64 | Notifications routes / push                                                 | V   | P   | L   | —   |                                   |

## 4. Top 15 for the web (Effect UI islands, rule 9; none in flight)

Placement rule: things you act on while working are **panel kinds** (open from the palette, dock like Usage); things
you configure are **Settings sections**. Every view: empty state with the next action, failure as `role=alert` with
the operation's hint, phone 390 px, 44 px targets, keyboard only. No new operations, no exposure change (§6 rule).

1. **Workspaces** panel — rows `workspaces.list` + `status`; row: Diff (`workspaces.diff` in a pre), Integrate, Remove (confirm).
2. **Checkpoints** panel (param `threadId`) — `checkpoints.list`, Diff, "Rewind to here" (`checkpoints.rewind`, confirm).
3. **Processes** panel — `processes.list`; Start/Stop/Restart; Logs pane polls `processes.logs` with `from` offset.
4. **Approval mode** — Settings › Agent: `approvals.getMode` segmented control → `approvals.setMode`.
5. **Skills** — Settings › Skills: `skills.list`, Show (`skills.get`), Import (`skills.importable` → `skills.import`), Remove.
6. **Memory** — Settings › Memory: search box (`memory.search`), `memory.list`, Note form, Forget (confirm).
7. **MCP servers** — Settings › MCP: `mcp.servers.list`, Add form (`mcp.servers.add`), Refresh, Remove.
8. **Health** — Settings › Health: `health.list` with Dismiss; "Run doctor" button → `installation.doctor` checks.
9. **Triggers** — Settings › Triggers — `triggers.list` with a confirmed Enable/Disable (`triggers.enable` /
   `triggers.disable`) and History (`triggers.history`, the open trigger is URL state); Fire and Remove are still open
   (2026-11-29, rank 6 of the channel parity order).
10. **Models** — Settings › Agent: `models.list` + `models.limits`, Refresh catalog, "Recommend" (`models.recommend`).
11. **Instructions** — Settings › Agent: `instructions.resolve` for the project: files applied, in order, with size.
12. **Backup** — Settings › General › Backup: Backup now (`installation.backup`), Restore (`restorePreview` → `restore`, confirm).
13. **Past sessions** — Settings › Past sessions — `sessions.search` with the query and the open session as URL state,
    `sessions.show` one session at a time (a page of messages, Load more, both asked for `@admin` like Memory and
    Instructions), and a confirmed `sessions.import` that names the thread it made; Sources (`sessions.sources`,
    `sessions.enable`) and Import recent (`sessions.importRecent`) are still CLI and agent only (2026-11-29, rank 7 of
    the channel parity order).
14. **Decisions** panel — `decisions.recent` grouped by thread; skip if ⟳ Activity lists decisions as a kind (check first).
15. **Improvements** — Settings › Improve — `improve.proposals` with the evidence and proof of each, Run review
    (`improve.review`), and a confirmed Apply / Dismiss (`improve.apply`, `improve.dismiss`) that says what it changed.
    Landed 2026-11-29 (`apps/web/src/web/views/islands/improve-component.ts`, `apps/web/test/improve.effect.test.ts`): a
    proposal with no proof is drawn without an Apply button, because `improve.apply` refuses it. Verdicts
    (`improve.verdict`) and the signals ledger still have no view.

## 5. Top 10 for the TUI (our renderer; Esc closes the top overlay, Tab/Shift+Tab move focus or a screen's section)

0. **Seam first: screen overlays** (§6 chunk T0). A screen = one declarative spec: load op, row formatter, keyed actions.
1. **Question card** — like the review card: options as `1..9`, free text in the composer, Enter → `questions.answer`.
2. **Thread actions** in the sidebar row: `r` rename (OpForm prefilled), `a` archive/unarchive, `f` fork, `t` tree screen.
3. **Checkpoints** screen (`/checkpoints`): list, `d` diff, Enter rewind (second Enter confirms).
4. **Workspaces** screen (`/workspaces`): list + status, `d` diff, `i` integrate, `x` remove (confirm).
5. **Processes** screen (`/processes`): list, `s` start/stop, `R` restart, Enter → log view polling `processes.logs`.
6. **Usage & budgets** screen (`/usage`): Tab switches Usage | Budgets; `u` resume a held budget.
7. **Approval mode + goal keys**: `/mode ask|auto` (`approvals.setMode`); `/goal pause|resume|complete`.
   Landed (2026-11-28): `/goal pause|resume` and the palette rows `goal.pause` / `goal.resume` call `goals.pause` /
   `goals.resume` for the open thread and the status line's chip draws the answer (`apps/tui/test/goal-actions.test.ts`).
   `/mode` and `/goal complete` are still open.
8. **Plugins** screen (`/plugins`): list, `e` enable/disable, `c` configure (OpForm), `v` revert.
9. **Accounts** screen (`/accounts`): status + quota per account, `l` login shows the command to run.
   Landed (2026-11-29, channel parity rank 5): `s` calls `accounts.status` for the row under the cursor and shows what the
   CLI answered in the detail view, `r` calls `accounts.refresh` and reloads `accounts.list`, so the new quota reading is
   the row's own rather than a result view that hides the other accounts (`apps/tui/test/screen-accounts.test.ts`).
10. **Setup** screen (`/setup`): `onboarding.status` steps, Enter on a step runs its action; coordinate ⟳ onboarding.

## 6. Chunks (Flash executors)

Global rules for every chunk: no new operation and no exposure/guard change (an op you need is not exposed → write it
in the report, render the row disabled with the hint, continue). Failing test first: write the test, run it, keep the
red line for the report. `node --run`, not `pnpm run`; 2 s default timeout; rerun a timeout alone (load 25–40).
**Do not touch**: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `apps/web/README.md`, `apps/web/test/errors.test.ts`, `apps/web/test/dev-session.ts`,
`plugins/webmcp/src/driver.ts`, `plans/*`, `views/{accounts,onboarding,shortcuts}-*` (⟳ onboarding),
`apps/web/src/web/login/` (⟳ serve-web), `views/thread-list.ts` + `participant-chip.ts` (⟳ profiles), any
`activity` file (⟳ activity-log), `apps/tui/src/app/timeline.ts` (⟳ profiles).

### W0 — island registry (1 executor; prerequisite for W1–W5) · lead adds 2 main.ts hunks

Files: new `apps/web/src/web/effect-ui/islands.ts`, new `apps/web/src/web/views/island-host.ts` (+ `island-host-body.ts`),
`apps/web/src/web/effect-ui/island.ts` (props), `apps/web/src/web/layout.ts`, `apps/web/src/web/shell-actions.ts`,
new `apps/web/test/islands-registry.test.ts`.
1. `islands.ts`: `export interface IslandEntry { id; label; icon; place: 'settings' | 'panel'; params?: ReadonlyArray<string>;
   load: () => Promise<IslandModule<unknown>> }` and `export const islands: ReadonlyArray<IslandEntry> = []`.
2. `island.ts`: add a `Context.Service` `IslandParams` (`Readonly<Record<string, string>>`) provided next to
   `KernelClient` in the mount layer (`{}` by default). Components keep props `{}`; Usage and Plugins are untouched and
   their tests stay green. A panel component reads `threadId` with `yield* IslandParams`.
3. `island-host.ts`: one `Bundle.lazy` like `views/plugins.ts:26-40` whose body mounts `islandMount` for an entry id;
   events: `{ _tag: 'OpenPanel', kind, params }` only.
4. `layout.ts`: after line 40, `registry.registerKind` for each `place: 'panel'` entry (`multiple: params !== undefined`).
5. `shell-actions.ts`: one palette row per entry, "Open <label>" (panel) / "Settings: <label>" (section).
6. Test (fails first: registry missing): one fake entry → a palette row exists, a panel kind is registered, the host
   mounts it in happy-dom and two panel instances keep separate params (AGENTS rule 7).
7. Lead hunks for `main.ts` (give the lead this text, do not apply): in `settingsSections` after the `profile` tab,
   `...islands.filter(e => e.place === 'settings').map(e => ({ value: \`island:${e.id}\`, label: e.label, panel: islandHost.view(model, h, e.id) }))`;
   in `panelView` before the final `h.p`, `const island = islands.find(e => e.id === panel.kind); if (island) return islandHost.view(model, h, island.id, panel.params)`;
   and `Bundle.withChild('islandHost', IslandHost, …)` next to `main.ts:177`.
Done: `pnpm exec vitest run apps/web/test/{islands-registry,island,usage.effect,plugins.effect,bundle-budget}.test.ts` pass.

### W1–W5 — web views (5 executors in parallel after W0; each adds lines only to `islands.ts`, lead merges them)

Per view: `apps/web/src/web/views/islands/<name>-component.ts` (copy the shape of `views/plugins-component.ts`: Model,
Message, Commands that call ops through `KernelClient`, view with YumCSS `css()`), `apps/web/test/<name>.effect.test.ts`
(copy `test/plugins.effect.test.ts`: empty state, failure alert, one action emits/calls the right op; make it fail first
by asserting the action before wiring it), screenshots `apps/web/artifacts/<name>-{desktop,phone}.png` via
`node verification/src/scratch/main.ts shot --name <name> --phone-tap Menu --select '#open-settings' --role 'tab:<Label>'`
(panels: open with the palette text "Open <Label>"). Only after the lead landed W0 + its main.ts hunks.

| Chunk | Views (§4 numbers)                                     | Executor |
| ----- | ------------------------------------------------------ | -------- |
| W1    | Workspaces (1), Checkpoints (2)                        | flash-w1 |
| W2    | Processes (3), Health (8), Backup (12)                 | flash-w2 |
| W3    | Skills (5), Memory (6), Instructions (11)              | flash-w3 |
| W4    | Agent section: Approval mode (4) + Models (10); MCP (7) | flash-w4 |
| W5    | Triggers (9), Decisions (14, after the Activity check), Past sessions (13), Improvements (15) | flash-w5 |

### T0 — TUI screen overlays + question card (1 executor, two revisions, in order)

Files: `apps/tui/src/app/{model,update,view,commands,lists,slash}.ts`, new `apps/tui/src/app/screens/{spec,index}.ts`,
new `apps/tui/test/screen-overlay.test.ts`, `apps/tui/test/questions.test.ts`. ⟳ team-space chunk F edits
`slash/model/update/commands.ts` too: whoever lands second rebases; tell the lead its `/team` can become a screen spec.
1. `screens/spec.ts`: `ScreenSpec = { id; title; slash; load: { operation; input(ctx: { thread: string | null }): Json };
   rows(output: Json): ReadonlyArray<{ key; label; detail; data: Json }>; actions: ReadonlyArray<{ key; label;
   operation; input(row): Json; confirm: boolean; then: 'reload' | 'result' | 'form' }>; sections?: ReadonlyArray<…> }`;
   `rows` decodes with Effect Schema (no casts).
2. `model.ts`: `Overlay` gains `{ _tag: 'Screen'; id; index; section; rows; confirming: string | null; error }`;
   `Msg` gains `ScreenLoaded`; `Command` gains `LoadScreen { id, operation, input }` (`commands.ts` via
   `connection.invokeEncoded`, failures → `error` with `describe`).
3. `update.ts` `updateOverlay`: case `Screen`: ↑↓/j k move, Tab/Shift+Tab section, action key → confirm-twice when
   `confirm`, then Invoke; Esc closes (already line 364). `lists.ts`/`slash.ts`: one palette row and one `/slash` per spec.
4. `view.ts` `drawOverlay`: list via `drawList` + a footer of action keys; error line in the danger role.
5. Test fails first: a fake spec → `/fake` opens it, `d` asks to confirm, second `d` emits `Invoke`, Esc closes.
6. Revision 2, question card: when `questions.list` for the open thread has an open question, draw it like
   `cardLines` (`view.ts:173`), digits pick options, Enter answers (`questions.answer`). Test with the harness flow.
Done: `pnpm exec vitest run apps/tui/test` pass; `MAOCODE_SCREENSHOTS=1` refreshes `apps/tui/test/__screens__`.

### T1, T2 — TUI screens (2 executors after T0; spec files + one line each in `screens/index.ts`, lead merges)

| Chunk | Screens (§5 numbers)                              | Executor |
| ----- | ------------------------------------------------- | -------- |
| T1    | Checkpoints (3), Workspaces (4), Processes (5)    | flash-t1 |
| T2    | Usage & budgets (6), Plugins (8), Accounts (9)    | flash-t2 |

Per screen: `apps/tui/src/app/screens/<name>.ts` + `apps/tui/test/screen-<name>.test.ts` (rows from a sample output,
action → right Invoke input; fail first by asserting the action before adding it) + a frame in `__screens__`.

### T2 follow-up — configuring and reverting a plugin from the TUI (DECIDED, 2026-11-29)

The Plugins screen listed, enabled and disabled plugins but could neither configure one nor serve an earlier version.
`plugins.history` is now the screen's second read, so its entries are rows of a `versions` section; `plugins.revert`
runs on a version row after a second press (`restoreFiles: true`, so the files on disk are the ones that serve), and
`plugins.configure` opens its form on the highlighted plugin's id with `config: null` (the defaults). A
`ScreenAction.appliesTo` keeps each key off the rows it cannot act on, so the footer and the keys page never advertise
a dead key. A paired agent reaches both keys through `tui.screen.act`, which refuses a key on a row it does not apply
to and leaves the revert's second press to the person (`confirm`). `esc` on that form goes back
to the screen it came from, reloaded where it was, while its answer belongs to no screen and closes to the composer
(`/drafts`'s create form proves that half). A supplementary read
(`plugins.history`) is skipped when no plugin file loaded, since only the host that loaded one answers it.
Evidence: [apps/tui/test/screen-plugins.test.ts](../../apps/tui/test/screen-plugins.test.ts) (a real plugin file edited
into a second version, then reverted, the file read back from disk) and
[apps/tui/test/actions.test.ts](../../apps/tui/test/actions.test.ts) (both keys, each only on its own rows).
Deferred (DEFERRED, 2026-12-01): `TuiControl`'s controller judges a command's `when` against the frame it published
last, not the terminal as it stands, so a precondition a person's own key lifted (pressing `esc` to close a screen) still
refuses a paired agent's next call. Landing it means re-reading the model before `allows`, in
`apps/tui/src/app/ui-control.ts`; `apps/tui/test/pairing.test.ts` types with no overlay open until then.
Later (after T0 lands, touches update/view): T3 thread actions (2) + `/mode` `/goal` (7); Setup (10) waits for ⟳ onboarding.

## 7. Done criteria (lead, per batch)

1. `pnpm exec vitest run apps/web/test/{islands-registry,island,usage.effect,plugins.effect,bundle-budget}.test.ts apps/web/test/*.effect.test.ts` → all pass.
2. `pnpm exec vitest run apps/tui/test` → all pass. `node apps/web/src/bundle-size.ts` → entry ≤ 65 000, initial ≤ 320 000 B gz.
3. `node --run typecheck`, `node --run lint` (ratchet unchanged or lower), `node --run fmt:check` → 0 errors.
4. Recount (expect web palette-only 22 → ≤ 7, TUI view 8 → ≥ 17): the name-match script used above —
   `rg -o --no-filename "\b[a-z][a-zA-Z]+\b" apps/web/src plugins/*/ui | sort -u` vs `tools.list` ids camel-cased.

## 8. Traps

1. Settings' tab strip already overflows at 1280 px: 7 new sections make it worse. Lead decision (main.ts, not a
   chunk): a vertical section list in Settings on desktop. Until then W-sections still work (the strip scrolls).
2. Palette results are unary only: `processes.follow` is a stream and not exposed; poll `processes.logs` with `from`.
3. `mao tui` through the scratch wrapper sat at "○ connecting" for 20 s once and connected in < 15 s the next run
   (load 25–40): rerun before calling a TUI flow broken.
4. Island tests need `// @vitest-environment happy-dom` on line 1 or the knip gate flags `happy-dom` unused.
5. `test/screens.test.ts` already exists in the TUI (frame snapshots): name new tests `screen-*.test.ts`.

## Lead decisions 2026-11-26 18:30 (W0 landed, main 02d50f43)

1. W1 applies W0's three main.ts hunks (A settings tabs from islands, B panelView island branch, C islandHost child + OpenedIslandPanel command, ~10 lines) in its first commit, together with its first real island, so the hunks compile against a real entry. Hunk text: x-ui-w0's report (copied below by the lead on dispatch).
2. Settings island tab focusing General first: acceptable until the vertical section list (deferred, main.ts).
3. `IslandEvents.OpenPanel` is the only upward event for now; a view needing another raises it in its report.
4. `runs.inspect` stays @default.

## T3 thread actions, TUI half — landed 2026-11-29 (`c5-thread-restore`)

The TUI renames, archives and restores the sidebar row under the cursor, and the archived rows are reachable at all.

1. **The row, not the transcript.** `r` opens the `threads.rename` form, `a` runs `threads.archive`, `u` runs
   `threads.unarchive` — each seeded with the row's id, never `model.selected`. The three are also typed commands
   (`tui.thread.rename` / `.archive` / `.restore`, `apps/tui/src/app/actions.ts`), so a paired agent drives the same
   Messages the keys send, and a thread the sidebar does not list is refused by name.
2. **The form seeds `thread` too.** `inputSkeleton` prefills the field that names the thread (`thread`, not only
   `threadId`), so the form opened from a row carries its id and the caret lands in the title's quotes.
3. **The archived rows have a way in.** `v` swaps the sidebar for `threads.list { includeArchived: true }` (one page of
   200, narrowed to `archivedAt !== null`), the panel title says `archived N`, and restore is `u` there; a successful
   archive or restore reads that page again so a row that moved never lingers. The live list stays `threads.watch`.
4. **Proof.** `apps/tui/test/thread-actions.test.ts` drives the keys and the typed commands and asserts the operation
   inputs (`{"thread":"t2"}`, `{"thread":"t2","title":"…"}`); `search-80x24.txt` and `__replay__/tui-session.frames.txt`
   were re-recorded after reading both diffs (the panel counts the rows it lists, and the sidebar footer now leads with
   `esc composer` and names the row keys).

The web half is no longer open: the thread list's row menu renames, archives and, on an archived row, restores
(`ef81e8fe`), the sidebar's Archived filter asks `threads.list { includeArchived: true }` instead of drawing nothing, and
`b3dbe279` proved it in a browser. `apps/web/test/thread-list.effect.test.ts` and
`apps/web/test/thread-list-archived.system.test.ts` cover the filter, the row menu, the keyboard, a reload that comes
back to the view the URL names, and Restore at 390 px. A restore dismisses the archive toast only when that toast is the
restored thread's own Undo (`Unarchived` in `thread-list-component.ts`), so a toast about another thread, or a plugin's
`api.toast`, keeps its place and its five seconds.

Still open: purge, which stays a palette row on both UIs.
