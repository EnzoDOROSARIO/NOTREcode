# Owner round 19: research on items 4, 7, 8, 10 and 15

Research only, 2026-12-05, on `main@origin`. Each item gives what maocode has today, what related software does, and a
recommendation with its cost. The maocode lead decided on it the same night: the decisions are in
[Decisions](#decisions-maocode-lead-2026-12-05) and supersede the recommendations below. Status tags follow
[plans/README.md](../README.md).

| Item | Ask                                   | Recommendation                                                                  | Cost        |
| ---- | ------------------------------------- | ------------------------------------------------------------------------------- | ----------- |
| 4    | Per-role memory                       | `DECIDED` (landed 2026-12-05): opt-in `memory: 'own'` on a preset, `role:<preset>` scope, one store | done |
| 7    | Tailscale plugin                      | `CANDIDATE`: `tailscale` plugin wrapping the CLI (status, serve, Taildrop); no ACL editor | 2–3 days    |
| 8    | Top-right slot of a chat view         | No new slot: `thread.header.actions` already holds both chips of img3            | 0           |
| 10   | monotykamary's post (pi-fabric)       | No plugin; port two ideas into `codemode`: warm sandbox, then read-only sPTC    | 1 + 2 days  |
| 15   | Replay slider in the live app         | `DEFERRED`: not worth it now; a ⋯ "Open in replay" once the web records         | 0 now       |


## Decisions (maocode lead, 2026-12-05)

| #   | Item                                   | Decision                                                                                                                                                                        | Status    |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1   | Per-role memory (4)                    | A `role:<preset>` scope; a preset opts in with `memory: 'own'`; the default stays the shared store. Landed 2026-12-05 ([memory README](../../plugins/memory/README.md)): role notes reach a digest only when it names that role and come first; subagents inherit through their own preset; the write stays explicit (`memory.note { scope: 'role:x' }`), prompted by the digest line, instead of a hidden default. The Memory page Role filter is deferred, not landed. | `DECIDED` |
| 2   | Tailscale plugin (7)                   | Off by default. `mao fleet add --tailnet` is slice 2. `tailscale serve` only on an explicit request; never Funnel without a separate owner opt-in.                              | `DECIDED` |
| 3   | Top-right of a chat view (8)           | No new slot. Two items in the existing header actions: Open in editor (the editors found on the host) and a land button (the existing landing command, behind a confirm).      | `DECIDED` |
| 4   | pi-fabric ideas (10)                   | A pre-started codemode sandbox behind a setting, off until a bench shows the win; the bench records its idle memory. Landed as `codemode.prestart` + `bench/codemode-prestart` (2026-12-05); kept off after an N=50 macOS + Linux rerun (≈100–125 ms saved per program for ≈35–41 MB idle) and a five-task DeepSeek Flash eval that showed no gain at the turn level (codemode README).                                                           | `DECIDED` |
| 5   | Replay slider (15)                     | Deferred ([31-deferred.md](../31-deferred.md#ui-parity)).                                                                                                                       | `DEFERRED` |
| 6   | Planner Sol route                      | Chosen per account from what each account's CLI lists, never hardcoded (landed: `agents` templates' `prefer` routes).                                                           | `DECIDED` |
| 7   | DSH secret backend                     | On by default, but it answers API-key secrets by name only, never DSH OAuth tokens; a resolution logs which backend answered (its name only).                                  | `DECIDED` |

## 4. Per-role memory

**Today.** `@maocode/memory` keeps one SQLite store with `scope: personal | project | team`
(`plugins/memory/src/contracts.ts:5`) and four kinds. `memory.digest({ project?, thread? })` builds the prompt block;
agent-loop asks for it once per thread and compaction epoch (`plugins/agent-loop/src/memory.ts`,
`prompt-prefix.ts`). Presets (`plugins/agent-presets/src/contracts.ts:41`) carry instructions, model, tools, approvals
and budget, but no memory field. agent-loop resolves the turn's preset (`plugins/agent-loop/src/plugin.ts:259`), so the
role is known where the digest is requested.

**References.**

1. dshfiles `@dshfiles/memory` (`~/dev/dshfiles/plugins/@dshfiles/memory/README.md:33-38`, `src/agent-scope.ts`): an
   agent with a `memoryScope` (default `agent:<handle>`) gets that scope's notes in its block; only its threads see them;
   a subagent inherits its spawner's scope through up to four parent hops. One store, one `scope` column, no second
   table. Notes of a foreign scope stay out of every block but remain searchable.
2. Claude Code subagents ([docs](https://code.claude.com/docs/en/sub-agents)): a `memory: user | project | local`
   frontmatter field gives the subagent its own memory directory (`~/.claude/agent-memory/<name>/`,
   `.claude/agent-memory/<name>/`, or the local variant), read into its prompt and written by it. Off unless set.
3. Letta ([memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks),
   [shared memory](https://docs.letta.com/guides/agents/multi-agent-shared-memory/)): every agent owns core memory
   blocks; a block can be attached to several agents, and an edit is seen by all of them at once. Role memory and shared
   memory are the same primitive with different attachments.
4. DSH native memory: per project and thread digests, no per-agent scope (the dshfiles plugin is what adds it).

**What a role memory is for.** A reviewer remembers "the owner rejects pill buttons", a planner remembers "chunks
under 250 lines", an executor remembers "run `node --run`, not `pnpm run`". Today these land in project or personal
notes, so every role pays their bytes in its prompt, and role-specific corrections dilute the shared block.

**Recommendation (`CANDIDATE`).** Adopt the dshfiles model, the cheapest of the three:

1. `NoteScope` gains `role:<presetId>` (a template literal Schema next to the three literals). One store, no new table.
2. `AgentPreset` gains `memory?: 'shared' | 'own'`, default `shared` (today's behavior). `own` means the digest adds the
   role's notes (budgeted inside the same `maxBytes`, role notes first) and `memory.note` from that agent defaults to
   `role:<presetId>` for `feedback` notes; `user` and `project` notes stay where they are today.
3. `memory.digest` takes an optional `role`; agent-loop passes the turn's preset id when the preset says `own`.
   Subagents inherit through the preset they run, not through parent hops (maocode starts subagents by preset, so
   dshfiles' hop walk is not needed).
4. Memory page: a Role filter next to Scope. `memory.search` stays global, like dshfiles, so a person or the lead can
   still find a reviewer's note.

Rejected: Letta-style shared blocks (a second primitive for what `team`/`project` scopes already do), a table per role
(dshfiles proved one column suffices). Open question for the lead: should the built-in roles (reviewer, planner,
executor) ship with `own`, or stay `shared` until an eval shows role notes help? Per AGENTS.md "Writing plugins" rule 1,
default `shared` until measured: the evals plugin can run one task with and without the role block.

Proof plan: `plugins/memory/test` digest with `role` includes only that role's notes; agent-loop test that an `own`
preset's turn requests the role; preset schema test for the new field.

## 7. A Tailscale plugin

**Today.** Nothing calls Tailscale. Related seams exist: `drop` (D1, D3, D4 landed) planned a `drop-taildrop` target
kind that was never started ([plugins/drop/README.md §D2](../../plugins/drop/README.md)); `serve-web.md` accepts plain HTTP from tailnet origins
(100.64.0.0/10, `*.ts.net`); `portals.md` and `plans/31-deferred.md` defer public links through `tailscale funnel`;
`compute-ssh` and `fleet` reach machines over ssh (which on the owner's fleet already runs over the tailnet);
`plans/15-inspiration.md` IN1 records tailcat. The owner rule from share-drop holds: no core feature may need Tailscale.

**References.**

1. Coder ([networking](https://coder.com/docs/admin/networking), [coder#2779](https://github.com/coder/coder/issues/2779)):
   embeds Tailscale's wireguard-go and DERP as a library; workspaces join Coder's own mesh, not the user's tailnet. The
   user never sees Tailscale. That is the "own the overlay" path: maocode's relay and carrier-iroh already play it.
2. Tailscale's own apps: `tailscale serve` (tailnet-only HTTPS with a `*.ts.net` certificate) and `tailscale funnel`
   (public), both with `--json` status ([serve](https://tailscale.com/docs/reference/tailscale-cli/serve),
   [funnel](https://tailscale.com/docs/reference/tailscale-cli/funnel)); Taildrop (`tailscale file cp --targets`,
   `file get --loop`) between one user's devices; `tailscale status --json` lists peers with OS and online state.
3. VS Code Remote: the Tailscale extension lists tailnet machines and opens them over Remote-SSH; the "install on a
   machine" step is VS Code Server bootstrapped over ssh. DevPod does the same with ssh providers. Neither edits ACLs.
4. ACLs: every tool above leaves the policy file to the Tailscale admin console or GitOps (`tailscale/gitops-acl-action`);
   writing ACLs needs an API key with admin rights.

**Recommendation (`CANDIDATE`).** One `tailscale` plugin, off by default, wrapping the local `tailscale` CLI through
`effect/process` (like `compute-ssh` wraps ssh). It contributes to existing seams instead of adding a parallel system:

1. **Machines** (query `tailscale.peers`): `tailscale status --json` decoded once; online, OS, `*.ts.net` name. Feeds the
   fleet/compute host pickers, so "install maocode on a tailnet machine" is the existing `compute-ssh`/fleet bootstrap
   with a host picked from the tailnet instead of typed. No second installer.
2. **Serve** (mutation `tailscale.serve`, approval): `tailscale serve --bg https / http://127.0.0.1:<port>` for
   `mao serve`, so the phone opens `https://<machine>.<tailnet>.ts.net` with a real certificate. Funnel is the same
   operation with `public: true`, which needs an explicit opt-in field (destructive-class) and stays behind the deferred
   portals decision.
3. **Taildrop** = drop's planned `tailnet` target kind (share-drop D2), contributed by this plugin, not a new drop path.
   Files and text only, never secrets. Inbound `file get --loop` into the inbox stays opt-in later.
4. **ACLs: reject for now.** The admin API key is a high-value secret, the policy file is shared with the whole tailnet,
   and none of the references edit it. A read-only "who can reach this server" check (`tailscale whois` on the request's
   peer) is the useful part and fits `web-auth` as an origin check.

Cost: 2–3 days (peers 0.5, serve 1, Taildrop target 1, tests with a fake `tailscale` on PATH plus an opt-in real run
`MAOCODE_TEST_TAILSCALE=1`). Open question: is "install maocode on a tailnet machine" a one-command bootstrap the owner
wants (`mao fleet add --tailnet <machine>`), or is the host picker enough?

## 8. Top-right of a chat view

**Today, already built.** `packages/runtime-contracts/src/ui.ts:48-50` declares `thread.header`,
`thread.header.lead` and `thread.header.actions` ("past five items (three on a phone) they fold into a menu"). img3's
two chips are both in `thread.header.actions`: `reviews.diff-stat` ("+386 −347", opens Review,
`plugins/reviews/src/ui-metadata.ts:25`) placed `before` `workspace-jj.chip` ("Own workspace · N to land ⌄",
`plugins/workspace-jj/src/ui-metadata.ts:33`, `src/ui/workspace-chip.ts:117-119`). Presence, ai-accounts and budgets also
contribute there.

**References.** Claude desktop (Code): diff stat that toggles the diff pane, then an "Open in" and a PR/commit button.
t3code (`~/.references/t3code/apps/web/src/components/chat/OpenInPicker.tsx`, `GitActionsControl`): Open-in-editor picker,
git actions (commit, push, PR), diff toggle. Codex app: Open (editor), Commit menu, diff toggle with +/−, terminal
toggle. Cursor agents window: Review changes, PR. DSH (img3): diff stat, workspace chip, ⋯, panel toggle. All of them put
"what changed" and "where it goes" at the top right, in that order, which is what maocode already does.

**Recommendation.** No new slot: the existing one has the ordering (`before`/`after`, `rank`), the phone fold and the
params. What the references have and maocode lacks are items, not slots: an "Open in editor" picker (t3code, Codex,
Claude) and a commit/land action (t3code, Codex). Both belong to `additions-2026-12-04.md`'s path-opener and
`host-open` slice and to `workspace-jj`'s land command, as `thread.header.actions` items. If the owner saw something
missing in maocode, it is likely the fold (only five items on desktop): check what folded before adding anything.

## 10. monotykamary's post: pi-fabric

**What it is.** Fetched with `mao tweets context <url>` on a scratch home (7.3 s, 4 video stills): tom (@monotykamary),
2026-12-02, "around 115.6x faster with some loading tricks and speculative programmatic tool calling, pi-fabric tool
calls now have (on average) a sub-millisecond overhead". The video's slides read "Run tools while the model types":
`pi.read` 0.00 ms (sPTC hit), `pi.find` 0.28 ms, `pi.grep` 1.35 ms, `git status` 1.15 ms, "QuickJS VM · bypassed
(0 ms boot)", "parallel wall: 1.4 ms". [pi-fabric](https://github.com/fabric-runtime/pi-fabric) (MIT) is a Pi extension:
one `fabric_exec` tool running model-written TypeScript in QuickJS (or Python/Monty), plus agents, mesh, councils.

**The two tricks.** (1) Zero-VM fast path: no sandbox boot for a program that only calls host tools. (2)
[Speculative PTC](https://raw.githubusercontent.com/fabric-runtime/pi-fabric/main/docs/speculation.md) (after
[Zhang 2026](https://alexzhang13.github.io/blog/2026/spec-ptc/)): while the tool call's `code` field streams, a scanner
finds completed calls with literal arguments to a closed read-only set (`read`, `grep`, `find`, `ls`, memory reads),
launches them, and serves the result at the real call site only if no mutation happened since (epoch) and the file's
`{mtime, size}` is unchanged; serve runs the full approval pipeline; take-once; dropped at turn end.

**Measured here.** maocode's `code.run` spawns a `node --permission` child per program
(`plugins/codemode/src/sandbox.ts`). [bench/codemode-spawn](../../bench/codemode-spawn/README.md) records 90 ms median on
this M1 Pro when quiet; one `api` call adds ~1 ms, so the whole cost is the child's boot. Rerun tonight
(`node plugins/codemode/bench/spawn.ts 10`, load average 29.9): spawn-ready median 174 ms, one-call program 160 ms,
noisy but the same shape. So pi-fabric's "115x" maps onto our 90 ms boot, not onto per-call kernel overhead.

**Recommendation.** Not a plugin: pi-fabric is a Pi extension on Bun/QuickJS with its own agents, mesh and durable
daemon, all overlapping maocode's kernel (golden rule 15). Port the ideas into `codemode`:

1. **Warm sandbox** (`CANDIDATE`, ~1 day): keep one pre-spawned, unused child per server, claimed by the next `code.run`
   and replaced in the background; start it on the first `toolcall_start` of `code.run` in a turn. Removes the ~90 ms
   from the critical path at the cost of one idle Node process (~40 MB) while codemode is on. Measure with the existing
   bench before and after.
2. **Read-only speculation** (`CANDIDATE`, ~2 days, after 1): maocode already marks operations read-only in the registry
   (`mao ops list --json`), so eligibility is a registry read, not a hand-kept list. Needs a streaming hook from
   `models.invoke` (tool-call deltas) into codemode, the epoch + freshness checks above, and a span attribute
   `speculated`. Worth it only for thinking models that stream long programs: measure turn wall time on an eval first,
   per "Writing plugins" rule 1 (off by default until it pays).

## 15. A replay slider in the live app

**Today.** The web has a replay player (`?replay=<url>`, `apps/web/src/web/replay/replay-page.ts`): play, step, speed
and a seek range input over the real timeline. It plays `.maoreplay` archives; only the TUI records them
(`mao replay record`, `apps/cli/src/commands/replay.ts`). The live web app does not record a session, and its thread view
marks playback with `replay: true` (`thread-view-part.ts:1439`).

**References.** Playwright Trace Viewer and Chrome DevTools Recorder scrub a recording, offline. Grafana and Datadog
scrub time on dashboards built for it. Loom and session replay tools (rrweb) are offline players too. No chat or coding
tool (DSH, Claude, Codex, t3code, Cursor, Linear) puts a scrubber over a live conversation: the transcript is already
the history, and scrolling is the slider.

**Cost of a live slider.** Two options, both poor value now:

1. Over the thread's stored messages (timeline "as of message N"): ~1–2 days (panel-local state, a header slot item,
   a filter in the timeline facts, two-panel independence test). Shows nothing scrolling does not, except tool cards
   re-collapsing.
2. Over a real recording: needs a web recorder first (replay plan §3.1, privacy projectors per operation): a week or
   more.

**Recommendation (`DEFERRED`).** Not worth it now. When the web records sessions, add one `⋯` item "Open in replay"
(a page command opening the archive in the existing player) — a half-day item, not a slider. Record the deferral in
[plans/31-deferred.md](../31-deferred.md) if the lead agrees.

## Sources checked

1. Repo: `plugins/memory`, `plugins/agent-presets`, `plugins/agent-loop/src/memory.ts`, `plugins/reviews`,
   `plugins/workspace-jj`, `packages/runtime-contracts/src/ui.ts`, `plugins/codemode`, `bench/codemode-spawn`,
   `apps/web/src/web/replay`, `plugins/drop/README.md`, `serve-web.md`, `portals.md`, `plans/31-deferred.md`.
2. dshfiles: `plugins/@dshfiles/memory` (README, `src/agent-scope.ts`).
3. References: `~/.references/t3code` chat header; the web pages linked above.
