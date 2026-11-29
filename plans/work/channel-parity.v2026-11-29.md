# Channel parity — measured matrix and the three slices worth taking

> Versioned 2026-11-29 from the lead thread's working copy (`plans/channel-parity.md`), read against `main@origin`
> `bf2e1b7f`. Scratch capture directories, host details and per-ID evidence links are dropped; the counts, the ranked
> journeys and the deliberate asymmetries stay.

Status: `DECIDED` finding (the matrix below is measured, not inferred). The three slices are `CANDIDATE`: each needs
the owner's go-ahead, and none adds a domain operation.

## Matrix — clean default profile, stock served Web owner, local TUI

**398 exposed unary tools: zero missing from both palettes; 131 have a Web row but the stock owner transport refuses
the call.** All 398 have a named CLI path and are reachable in built-in MCP (398 flat; 11 direct + 387 deferred for a
normal client). `@tools`, plugin/profile toggles, and remote/guest grants move these counts; this is not a claim about
every installation.

| Exact id set | Count | CLI | MCP | Web palette | Local TUI palette |
| --- | ---: | --- | --- | --- | --- |
| Marked tools **minus** list A | 267 | named | yes | row + transport permits | row |
| **A** — marked, stock Web owner transport does not serve | 131 | named | yes | row, but 403 | row |
| **B1** — live registry minus marked, named CLI target | 9 | named | no tool | no generated row; 5 backing calls already used | no generated row; 4 backing calls already used |
| **B2** — live registry minus marked, no named CLI target | 96 | generic `ops run/watch` only, where resolvable/allowed | no tool | no generated row | no generated row |
| **C** — contracts-only ids absent from this live profile | 73 | 41 named targets, 32 contract/generic only | not on this boot | not on this boot | not on this boot |

Denominators: 503 live ids, 236 lacking at least one usable tool-channel route (A+B1+B2); C is 73 additional cold
contracts, not 73 shipped feature gaps. Cold list 332, intersecting live in 259. 492 command-report rows (349
generated, 111 hand-written/contributed operation-target rows, 29 local, 3 any-operation). `ops list` is
contracts-only, not authority: `--help --all` prints the group index on this snapshot and `guide commands --json`
supplied the leaf→id map.

Reproduce: a sealed `MAOCODE_HOME` with `HOME` set to it, then `node apps/cli/src/main.ts` with `--help --all`,
`ops list --json`, `guide commands --json`, `tool operations.list '{}'`, `tool tools.list '{}'`; join `.id`/`.operation`
against CLI `target.operations`; MCP stdio `initialize` + `tools/list` (a generic client deferred-set check); for A,
subtract `exposureOf(['@default','@ui','@admin'])` from the tools. B1's nine are `agent.events`, `agent.run`,
`messages.watch`, `runs.watch`, `drafts.watch` (backed by dedicated UI) plus four live CLI operations whose exact id
has no client row. B2's 96 are diagnostic/stream/backing calls (accounts provisioning, activity scan, fs tools, goals
watchers, leftovers, notify, presence, reviews, shell, triggers, web grants) with no new palette exposure by inventory
alone.

## Ranked work by user journey — binding, then UI command, then operation

| Rank | What the user hits | Cheapest seam |
| ---: | --- | --- |
| 1 | **Tidy threads:** TUI rename/archive/restore are raw operations; the generic input seeds `threadId`, not `thread`. Web rename/archive work; Restore is a transient Undo and page loads omit `includeArchived`. | TUI typed command for the highlighted row (reuse the form), archive/restore with `threads.list {includeArchived:true}`; Web reads the flag and binds the existing unarchive operation. |
| 2 | **Set approval mode for this thread:** `approvals.getMode` / `approvals.setMode`, no guided control, both 403 on stock Web; TUI `/plan` is `agent.mode`, not approvals. | New typed UI commands: read the mode, then human `setMode` or reset with `mode:null`; confirm `full-access` explicitly, never preselect. Add only these ids to the minted owner grant after owner approval. |
| 3 | **Something broke:** `mao doctor` / setup. `installation.doctor` is Web Health; TUI `/health` is `health.list`/`dismiss`; `onboarding.status` is not a guided `/setup`. | Bind `/doctor` to the existing dialog/result; later a read-only Setup screen with the next action. |
| 4 | **Palette says yes, server says no:** all of A, notably `context.compact`, `accounts.refresh`, `mcp.servers.list`, `sessions.search`. | Fix the error/presentation seam first: explain the transport refusal in the form with an owner-only hint or an alternative; no auto-config. Pre-emptive filtering intersects the transport's effective grant server-side, never a client allowlist. |
| 5 | **Tune the install:** TUI config has no guided get/diff/search/set/unset; Accounts has no status/refresh/add; Plugins has no row-based configure/revert/install/update/remove. | UI commands over existing operations; Web already has General/Accounts/Plugins. |
| 6 | **Keep work moving:** TUI goal chip only reads; no guided pause/resume/complete. Web Wake is thread-scoped, not a manager. | UI commands; TUI current-goal pause/resume first. |
| 7 | **Inspect history:** `sessions.search/show/import`, `settings.preview`, `improve.proposals` lack dedicated flows. Web Decisions is covered by Activity. | Lazy read-first UI commands. |
| 8 | **Occasional opt-in workflows:** Drop, federation grants, `tests.plan/run`, `compute.*`, `fleet.workers`. | CLI-first; a UI only when one is used repeatedly. |

## Three slices

1. `o3-tui-thread-rename` — TUI rename for the highlighted row, then archive/restore through the existing operations;
   Web loads archived rows and shows Restore.
2. `o3-approval-mode` — Web owner thread control in two commits: read + guided set (approval mode is a human decision;
   it stays human-only).
3. `o3-tui-doctor` — one catalog-gated `/doctor` binding to the existing operation dialog and result.

## Deliberate asymmetry — do not "fix"

1. **Human decisions:** approve/deny/send, question answers, review decisions, mode escalation and sign-in
   confirmation may have human UI controls, never agent-callable substitutes or replayed side effects.
2. **Destructive/admin:** no one-key purge, auto-confirm, blanket `@tools` enablement or guest widening. Keep explicit
   confirmation, preview and rights for rewind, backup restore, removals, grants and trust.
3. **Terminal/host only:** external `config edit`/`config.write`, `processes.follow` and raw `logs -f`, foreground
   `triggers run`, `serve`/daemon control, `lkg`/build recovery, stdio MCP/ACP, completion scripts, interactive
   provider auth and terminal pairing. Expose status and hints; never clone shell lifecycle into the app.
4. **Verification boundary:** the counts, MCP listings and representative owner-transport responses were verified on a
   fresh catalog; the existing zero-config-widening selector passed its two baseline tests. Proposed red/green
   assertions are executor work, not recorded here. No browser or TUI interaction, no full suite.

O3 inventories reachability; O4 owns reusable plugin placement; A3 owns the control protocol. Do not add a
cross-channel business operation to make a palette row work.
