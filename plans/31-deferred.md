# 31 — Deferred, candidate and open items: one index

Status: `DECIDED` 2026-11-26 (user asked whether the "for later" decisions are stored somewhere). Until this sweep they
lived only in the thread folder (`.tmp/plans/*.md`, `.tmp/wave5-queue.md`), which is not versioned: a cleaned workspace
would have lost them.

Every row below is one deferred, "later", `CANDIDATE`, unlanded follow-up chunk or open question, with its status tag,
a one-line reason, the source plan it came from and the date of the decision. Sources are `.tmp/plans/<name>.md` unless
the Source column names `wave5-queue.md`. The full design stays in its source; this index holds rows only.

Topics that already have a versioned plan record their rows there, not here: the thin client in
[03-harness.md](03-harness.md#performance-budgets), the TUI renderer and Effect UI in
[30-effect-ui.md](30-effect-ui.md#6-open-for-later), install-less sharing in
[29-install-less-sharing.md](29-install-less-sharing.md).

Status tags follow [README.md](README.md#status-legend). A row that needs more than one line needs its own plan.

## Repository tooling

| Item                                                                                         | Status   | Why                                                                                                                                                                                                                                                                                                                                               | Source                                                                                         | Date       |
| -------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------- |
| Block destructive Git commands in colocated agent worktrees                                  | DEFERRED | Git can already mutate files and index before a reference-transaction hook runs.                                                                                                                                                                                                                                                                  | 14-gap-audit.md §16                                                                            | 2026-11-27 |
| Split the Settings-only URL parameters into a lazy decoder                                   | DEFERRED | This work raised the entry budget 65 300 → 66 000 (A4, measured 65 952 B gz, +705 B over the 65 247 the usage charts left; 48 B of headroom): the split would put the page back under 65 300, and it is a bigger change than the port that ends here.                                                                                             | work/url-state.md                                                                              | 2026-11-29 |
| Sorted review pins: a `// pin:` marker, a `sorted-pin` lint rule, and the one-time sort pass | OPEN     | D2 of work/deterministic.md, after D1. Sorting `packages/runtime/src/exposure.ts` reorders 348 permission lines in one commit, a conflict magnet of its own while stacks are in flight, and Oxlint 1.95 may not run a JS plugin's autofix: check `context.report({ fix })` first, else the rule reports the offending pair and a person moves it. | [deterministic](work/deterministic.md#chunks-and-owners-disjoint-files)                        | 2026-11-29 |
| `MAOCODE_TIMEOUT_SCALE` for a land under load (E2)                                           | OPEN     | Divided from E1, which landed as the affected-test selection. The scale must be read through `Host` (no `node:os`), the land tool sets it from load, and a failure under scale > 1 reruns the failing file alone and reports `FLAKY_UNDER_LOAD` instead of passing.                                                                               | [deterministic](work/deterministic.md#chunk-e--load-aware-timeouts-and-affected-tests-after-b) | 2026-11-29 |

## Plugins

| Item                                                                                 | Status    | Why                                                                                                                                                                                                                                                                                                                                                                                   | Source                                                           | Date       |
| ------------------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------- |
| A helper file imported by two plugins refreshes only in the one that reloaded        | DEFERRED  | `plugins.imports: 'closure'` invalidates a source's whole Vite graph before importing a changed plugin, and a plugin that did not change keeps the module it was loaded from, so its view of a shared helper stays the one it imported first. Fixing it means reloading every plugin whose graph contains the changed file, which turns one file save into N generations.             | [hmr-everywhere](work/hmr-everywhere.v2026-11-27.md#progress)    | 2026-11-29 |
| `plugins.revert` under `imports: 'closure'` restores plugin files, not their helpers | DEFERRED  | The loader runs the files on disk, so it can only serve a historic version by writing the plugin file back (it does, and refuses the newer content). Helper files are not versioned, so a revert to a version whose helper differed serves the historic plugin code against today's helpers. Versioning a plugin's whole graph would need the history to keep each helper's blob too. | [hmr-everywhere](work/hmr-everywhere.v2026-11-27.md#progress)    | 2026-11-29 |
| A browser-only harness with a local WebGPU model (lo0)                               | DEFERRED  | A new deployment target, not a feature: the web app is a client of a server. Reopens when a local WebGPU model completes a tool loop on a measured task.                                                                                                                                                                                                                              | [15-inspiration IN4](15-inspiration.md#owners-links-2026-11-30)  | 2026-11-30 |
| A `compute-northvm` provider                                                         | DEFERRED  | Closed waitlist, no public SDK or terms; `compute-microvm` covers self-hosted microVMs. Reopens when the SDK is public and priced.                                                                                                                                                                                                                                                    | [15-inspiration IN8](15-inspiration.md#owners-links-2026-11-30)  | 2026-11-30 |
| Content-provenance gate: outbound tools ask once a thread read untrusted content     | CANDIDATE | Pine's safety model; needs a security-plan design (what counts as outside content, which tools are outbound), not a work order.                                                                                                                                                                                                                                                       | [15-inspiration IN10](15-inspiration.md#owners-links-2026-11-30) | 2026-11-30 |
| H9 in-process code HMR for built-in plugins in `mao dev`/`--hot`                     | DEFERRED  | The plan marks it `CANDIDATE` and says to ask before starting; the kernel already does the swap, so it is a second consumer of the H6 runner, not new logic.                                                                                                                                                                                                                          | [hmr-everywhere](work/hmr-everywhere.v2026-11-27.md#progress)    | 2026-11-29 |

## Portals

| Item                                                                                 | Status   | Why                                                                                   | Source     | Date       |
| ------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------- | ---------- | ---------- |
| Public links: `portals.publish { id, until ≤ 7 d, confirm }` over cloudflared/funnel | DEFERRED | `@admin`, approval-gated; deferred in the lead decisions, not v1                      | portals.md | 2026-11-26 |
| Amp-style services file (`PORTAL_URL`, `.amp/services.yaml`) for multi-port apps     | DEFERRED | v1 is one portal per port; the services file is a follow-up chunk                     | portals.md | 2026-11-26 |
| Iroh as the first carrier rung                                                       | DEFERRED | stays behind the relay until per-request QUIC streams beat it in `bench/page-load.ts` | portals.md | 2026-11-26 |

## Spaces

| Item                                                                  | Status    | Why                                                               | Source    | Date       |
| --------------------------------------------------------------------- | --------- | ----------------------------------------------------------------- | --------- | ---------- |
| Team spaces spanning installations (federation)                       | DEFERRED  | local per installation first, after team-space A2                 | spaces.md | 2026-11-26 |
| Presigned R2 streaming store for media larger than 20 MiB             | CANDIDATE | raise `maxBytes` per installation now; streaming is a later chunk | spaces.md | 2026-11-26 |
| Rich editor (ProseMirror + y-prosemirror)                             | CANDIDATE | v1 is Markdown in Y.Text only                                     | spaces.md | 2026-11-26 |
| Pins for threads with no workspace (agent-loop prompt hook, chunk C8) | DEFERRED  | needs a new prompt seam; chunk C8 after C5, not v1                | spaces.md | 2026-11-26 |
| Spaces on by default once used                                        | CANDIDATE | opt-in v1; it adds about 20 tools to every agent                  | spaces.md | 2026-11-26 |
| Public read-only page links through share-links                       | REJECTED  | out of scope, as asked                                            | spaces.md | 2026-11-26 |

## Team space

| Item                                                                                                    | Status   | Why                                                               | Source                                      | Date       |
| ------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------- | ------------------------------------------- | ---------- |
| Outside-team viewers through the invite flow's guest login                                              | DEFERRED | later, not v1                                                     | team-space.md                               | 2026-11-26 |
| Commit-trailer injection for git-worktree and the agent's own shell commits                             | DEFERRED | chunk G after C (`JJ_CONFIG` template, git `commit-msg` hook)     | team-space.md                               | 2026-11-26 |
| Join requests held while the owner installation is offline                                              | DEFERRED | a joiner gets "not sent yet" and retries; the local queue is TV15 | team-space.md                               | 2026-11-29 |
| Key rotation for an installation without a central directory (who owns a roster entry after a rotation) | OPEN     | decides whether a roster entry follows a person or a key (TV17)   | team-space.md, 04-federation-multiplayer.md | 2026-11-29 |

## Invites

| Item                                           | Status   | Why                                                              | Source           | Date       |
| ---------------------------------------------- | -------- | ---------------------------------------------------------------- | ---------------- | ---------- |
| Relay browser invites (chunk R)                | DEFERRED | local-only v1 uses a tailnet or tunnel URL as `publicUrl`        | invite-collab.md | 2026-11-26 |
| Presence and co-editing for federated invitees | DEFERRED | chat and runs cross installations now, presence and drafts later | invite-collab.md | 2026-11-26 |

## Secrets

| Item                                                               | Status   | Why                                                             | Source           | Date       |
| ------------------------------------------------------------------ | -------- | --------------------------------------------------------------- | ---------------- | ---------- |
| Windows credential store (`@napi-rs/keyring`)                      | DEFERRED | opt-in plugin, later                                            | secrets-store.md | 2026-11-26 |
| Vault writes (`secrets.writeTo`: `secret` CLI, `op`, 1Password, …) | DEFERRED | vaults are read-only in v1; the write target is a later setting | secrets-store.md | 2026-11-26 |

## Runtimes

| Item                                  | Status   | Why                                                                           | Source      | Date       |
| ------------------------------------- | -------- | ----------------------------------------------------------------------------- | ----------- | ---------- |
| C0: one real Mistral Vibe turn        | OPEN     | waits for Vibe 3.x from Nix, then a user sign-in; chunk C waits               | runtimes.md | 2026-11-26 |
| A second account per Copilot/Vibe     | DEFERRED | one account each until a real second login proves the keychain is not shared  | runtimes.md | 2026-11-26 |
| Re-record C0 with DeepSeek V4.1 Flash | DEFERRED | user uses only V4.1 Flash through Vibe; the recorded turn used Vibe's default | runtimes.md | 2026-11-26 |

## Activity

No rows: all four questions (follow, config-change history, `usage.entries`, decision/trace visibility) were decided
on 2026-11-26 15:55 and are in the plan's chunks.

## Onboarding

| Item                                                         | Status    | Why                                                            | Source        | Date       |
| ------------------------------------------------------------ | --------- | -------------------------------------------------------------- | ------------- | ---------- |
| `mao demo` scripted tour                                     | CANDIDATE | after chunks A–F                                               | onboarding.md | 2026-11-26 |
| `/init` writes the project's AGENTS.md as an onboarding step | CANDIDATE | optional step, after E                                         | onboarding.md | 2026-11-26 |
| TUI parity (H: keymap-aware rotating tips)                   | CANDIDATE | lead 14:45: later; X3 after C, only if Q4 says yes             | onboarding.md | 2026-11-26 |
| Mistral Vibe as an `AccountKind`                             | DEFERRED  | later, not this wave; needs its CLI's detect/status/login argv | onboarding.md | 2026-11-26 |

## Obvious

| Item                                                              | Status   | Why                                                                   | Source         | Date       |
| ----------------------------------------------------------------- | -------- | --------------------------------------------------------------------- | -------------- | ---------- |
| Secret storage (obvious chunk F)                                  | DEFERRED | replaced by secrets-store.md, queued as its own task                  | obvious.md     | 2026-11-26 |
| Plugin option descriptions derived from the option Schema's JSDoc | OPEN     | settings registry shows `relay <key>.`; queued finding, not built yet | wave5-queue.md | 2026-11-26 |

## Event bus storage

| Item                                                                          | Status     | Why                                                                                                                                                                                                                   | Source                           | Date       |
| ----------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------- |
| Bus records carry references instead of the encoded value                     | `REJECTED` | one copy of the text instead of three, but a subscriber in another process would have to read `messages` to decode an event, which changes what `subscribe` hands out; the three copies are not the same bytes anyway | plugins/events-bus/README.md     | 2026-11-29 |
| A message send stops publishing its thread row when the thread did not change | `OPEN`     | 136 B and one row a send for a record whose text it does not carry; `plugins/threads` owns whether a watcher may miss an `updatedAt` bump, not the bus                                                                | plugins/events-bus/bench/cost.ts | 2026-11-29 |
| A socket transport delivers `wait` as a server push instead of a probe        | `OPEN`     | the probe is a local file lookup; a remote installation's bus has to be woken by the server it shares                                                                                                                 | plugins/events-bus/README.md     | 2026-11-29 |

## Lazy boot and memory

| Item                                                                   | Status    | Why                                                                                                                                                    | Source                                               | Date       |
| ---------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | ---------- |
| V8 startup snapshot (`--build-snapshot`) spike                         | CANDIDATE | whole CLI fails at module eval (`createRequire('node:http')`); row in plans/20, not a chunk                                                            | lazy-boot.md                                         | 2026-11-26 |
| MCP idle heap: find and cut the ~10–12 MB old space                    | OPEN      | follow-up task `mcp-idle-heap`, planner first, measure retainers                                                                                       | lazy-plugins.md                                      | 2026-11-25 |
| Lazy plugin activation (load a built-in's impl on first invoke)        | REJECTED  | measured: the win is too small; recorded as a plans/17 row                                                                                             | lazy-plugins.md                                      | 2026-11-25 |
| `mao serve` MCP endpoint: lazy `sync`, drop retained `outputSchema`    | CANDIDATE | measure `mao serve` idle with and without the `mcp` route first                                                                                        | mcp-heap.md                                          | 2026-11-26 |
| `write`'s discarded output schemas; `toolsetFor` per-call schema build | CANDIDATE | measure a scripted 3-step turn before touching either                                                                                                  | mcp-heap.md                                          | 2026-11-26 |
| Forged unified program (one inlined artifact per profile)              | DEFERRED  | no shipped-Bun workload win; early idle memory grew. Reopen only with a parity-correct, material sustained CPU or memory win on Linux over normal boot | [forge-decision](work/forge-decision.v2026-11-29.md) | 2026-11-29 |

The memory options already indexed in [03-harness.md](03-harness.md#performance-budgets) (`--optimize-for-size`, the
supervisor daemon's own bundle entry, Node SEA) stay there.

## UI parity

| Item                                                 | Status   | Why                                                                                                                 | Source       | Date       |
| ---------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------- | ------------ | ---------- |
| Vertical settings section list                       | DEFERRED | a Focused island tab focuses General first until then; needs a `main.ts` change                                     | ui-parity.md | 2026-11-26 |
| Upward island events beyond `IslandEvents.OpenPanel` | OPEN     | a view needing another raises it in its report                                                                      | ui-parity.md | 2026-11-26 |
| MCP add and remove forms in Settings                 | DEFERRED | both write a configuration (and a secret) the person did not type; `mao mcp add` / `mao mcp remove` stay the way in | ui-parity.md | 2026-12-01 |
| `models.catalog.refresh` from the web page           | DEFERRED | a network fetch that writes the catalog: the page only reads (`models.list`, `models.limits`, `models.recommend`)   | ui-parity.md | 2026-12-01 |
| Screenshots for Settings › Models and MCP servers    | OPEN     | the two sections land with unit proof only; desktop and phone shots need a scratch instance                         | ui-parity.md | 2026-12-01 |

## Serve-web

No rows: all four questions (default `@ui` exposure, startup login link, `web-app` on by default, plain HTTP outside a
tailnet) were decided on 2026-11-26 13:10 and 13:50.

## Remote visibility

| Item                                                              | Status   | Why                                                                       | Source               | Date       |
| ----------------------------------------------------------------- | -------- | ------------------------------------------------------------------------- | -------------------- | ---------- |
| Generic `--watch` on generated query commands with a subscription | DEFERRED | separate task after this plan                                             | remote-visibility.md | 2026-11-26 |
| Chunk D's Foldkit view as an Effect UI plugin module              | DEFERRED | ships as Foldkit v1 now; migrates with plugin modules in plans/30 phase 2 | remote-visibility.md | 2026-11-26 |

## Profiles

| Item                                                      | Status   | Why                                                                                | Source      | Date       |
| --------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------- | ----------- | ---------- |
| Three avatar hue tokens (`violet` plus two) in the preset | OPEN     | red and amber are semantic; the palette stays cobalt/green/ink until design agrees | profiles.md | 2026-11-26 |
| Settings › Profile as an Effect UI plugin module          | DEFERRED | ships as a Foldkit plugin module now, migrates in plans/30 phase 2                 | profiles.md | 2026-11-26 |

## Delta

| Item                                  | Status   | Why                                                                            | Source            | Date       |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------ | ----------------- | ---------- |
| Per-VCS interface seam (#3)           | DEFERRED | until a third backend shows up                                                 | delta-research.md | 2026-11-26 |
| `delta-share` plugin (#4)             | REJECTED | user 18:05: the team does not use Delta                                        | delta-research.md | 2026-11-26 |
| Small queued chunks: #15, #6, #8, #14 | OPEN     | #15 lands in the session-import plugin; the rest are queued, not in this slice | delta-research.md | 2026-11-26 |

## Assist (get-help)

| Item                                                           | Status    | Why                                                          | Source       | Date       |
| -------------------------------------------------------------- | --------- | ------------------------------------------------------------ | ------------ | ---------- |
| Operation names (`assist` / `get-help`)                        | OPEN      | recommended pair, user not asked                             | help-link.md | 2026-11-26 |
| Per-command approval for reads                                 | OPEN      | auto-allowed and logged is recommended, stricter is possible | help-link.md | 2026-11-26 |
| iroh relay choice: n0 public, self-hosted on the VPS, or none  | OPEN      | a third party would see IPs; needs the user's call           | help-link.md | 2026-11-26 |
| Live path upgrade (relay → direct mid-session)                 | OPEN      | v1 or v2 after the ladder ships                              | help-link.md | 2026-11-26 |
| Release signing: minisign key or SHA256SUMS only               | OPEN      | needs a key holder and its `secret:` alias                   | help-link.md | 2026-11-26 |
| Windows                                                        | DEFERRED  | row in plans/17                                              | help-link.md | 2026-11-26 |
| `github` keys (upterm `--authorized-user github:x`)            | CANDIDATE | not in this plan, noted in the README                        | help-link.md | 2026-11-26 |
| GUI sharing, unattended access, sudo forwarding, our own relay | DEFERRED  | out of scope for the v1 help session, as asked               | help-link.md | 2026-11-26 |

## ACP

| Item                                                                                                                             | Status   | Why                                                                     | Source | Date       |
| -------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------- | ------ | ---------- |
| `session/set_mode`, `available_commands_update`, plan updates, `fs/*`/`terminal/*` delegation, `session/resume`, `session/close` | DEFERRED | left for later, after the editor integration lands                      | acp.md | 2026-11-25 |
| Share the turn driver with `apps/cli/src/turn.ts`                                                                                | DEFERRED | adapted, not shared; a follow-up extracts it into `@maocode/agent-loop` | acp.md | 2026-11-25 |

## Notifications

| Item                                                              | Status   | Why                                                                   | Source    | Date       |
| ----------------------------------------------------------------- | -------- | --------------------------------------------------------------------- | --------- | ---------- |
| Optional `participant` on `push.subscribe`, allowed for the owner | OPEN     | a security decision; a phone currently gets only rows for its own did | notify.md | 2026-11-26 |
| In-app sound and toast                                            | DEFERRED | plugin UI modules have no stream API; needs an `apps/web` edit        | notify.md | 2026-11-26 |
| Email channel                                                     | DEFERRED | needs an SMTP/provider transport plus a secret                        | notify.md | 2026-11-26 |

## Sharing (share-links)

| Item                                                                   | Status   | Why                                               | Source   | Date       |
| ---------------------------------------------------------------------- | -------- | ------------------------------------------------- | -------- | ---------- |
| Publishing through a tunnel (cloudflared / Tailscale Funnel)           | DEFERRED | follow-up, not this wave                          | share.md | 2026-11-25 |
| Members admit guard so only thread owners create public links          | DEFERRED | follow-up, not this wave                          | share.md | 2026-11-25 |
| `workspaces.integrate` marks a thread settled at once (workspace hook) | DEFERRED | a workspace-jj hook is a follow-up, not this wave | share.md | 2026-11-25 |
| Web UI chips (settled, share dialog)                                   | DEFERRED | once `main.ts` is free                            | share.md | 2026-11-25 |
| Observers that purge runs, artifacts and notes of a purged thread      | DEFERRED | follow-up, not this wave                          | share.md | 2026-11-25 |

## Browser UI

| Item                                                                                                               | Status   | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Source             | Date       |
| ------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ---------- |
| Stale phone `top` offset in `thread-branches-component.ts:157`, `thread-context-component.ts:227`, `picker.ts:101` | DEFERRED | those sheets cover the phone header; apply B7 or anchor under the header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | browser.md         | 2026-11-25 |
| `web.system.test.ts` keeps its own `openSidebar` / `openMenu`                                                      | DEFERRED | switch it to the shared helpers in a cleanup                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | browser.md         | 2026-11-25 |
| Desktop `#thread-title` is 1 px wide (the actions row takes 903 px)                                                | OPEN     | needs a UI look in `thread-panel.ts`, owned by the other session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | browser.md         | 2026-11-25 |
| Live-turn settlement in the web thread view                                                                        | DEFERRED | `runs.watch` replays a `failed` from an earlier attempt of the same run id (a retry reuses the id) and `RunEventBody`'s lifecycle carries no attempt id or epoch, so the view cannot tell that terminal from the current attempt's and settling on it stops a retry's Stop/steer early. Needs an attempt id on run lifecycle events plus a replay boundary, then the regression "a replayed failure from an earlier attempt does not settle a retried run" in `apps/web/test/thread-view-part.test.ts`, which is not in the tree yet: its fixture drives the settlement message the watcher would add, so it lands with the attempt id (recorded red in `fix(web): draw one row per tool call while a turn streams`). | next-04-web-settle | 2026-11-29 |

## Features catalog

Plan only (the user does not want test friction while the UI churns); each of these is an unanswered default.

| Item                                                                  | Status | Why                                                         | Source      | Date       |
| --------------------------------------------------------------------- | ------ | ----------------------------------------------------------- | ----------- | ---------- |
| Where `features.json` lives: `<package>/` or `docs/catalog/<id>.json` | OPEN   | recommended next to code; not ratified                      | features.md | 2026-11-26 |
| JSON or a typed `features.ts`                                         | OPEN   | JSON keeps tooling from importing plugin code; not ratified | features.md | 2026-11-26 |
| Replace `## Use cases` with the generated `## Features`               | OPEN   | recommended, or keep both texts                             | features.md | 2026-11-26 |
| `reach` grammar: `at/expect/phoneTap` now, port dshx steps later      | OPEN   | recommended now                                             | features.md | 2026-11-26 |
| When to wire `features:check` into `pnpm run lint`                    | OPEN   | proposed when the UI is declared stable                     | features.md | 2026-11-26 |
| Cap unit: per-plugin `missing` count or a yes/no gated list           | OPEN   | per-plugin count recommended                                | features.md | 2026-11-26 |

## Queue holds

Chunks and asks that are waiting on something, from `wave5-queue.md` (2026-11-26).

| Item                                                       | Status | Why                                                                                                               | Source         | Date       |
| ---------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------- | -------------- | ---------- |
| Assist A4 stack (`ytlnzvow` + `synqmtys`), held not pushed | OPEN   | the MCP refusal test times out after the merge                                                                    | wave5-queue.md | 2026-11-26 |
| `mao assist` needs a published `cli-v*` release            | OPEN   | no `cli-v*` release exists yet, so the one-liner host has nothing to install                                      | wave5-queue.md | 2026-11-26 |
| Serve-web chunk C (`e26f9cda`) held                        | OPEN   | its release grep needs the route in the graph from x-web-b                                                        | wave5-queue.md | 2026-11-26 |
| Linux trial blocked on ssh                                 | OPEN   | `ssh` refused (publickey): the Mac key is not in the remote user's `authorized_keys`                              | wave5-queue.md | 2026-11-26 |
| Wave 6 holds: models-catalog, shortcuts-sheet              | OPEN   | models-catalog until the agent-loop route work settles, shortcuts-sheet until the other session's `main.ts` lands | wave5-queue.md | 2026-11-26 |

## Follow-ups from 2026-11-27

| Item                                                       | Status    | Why                                                                                                                                                                                              | Source                                         | Date       |
| ---------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | ---------- |
| Linux reboot proof for `mao serve install`                 | DEFERRED  | Starting and using the user unit on Linux is proven; reboot the host and check that it starts at boot without a login. Its trial screenshots are retired; re-record them with placeholder hosts. | [Verification debt](17-verification-debt.md)   | 2026-11-27 |
| Viewer-role browser sessions                               | DEFERRED  | A viewer needs an explicit read-only exposure group; do not reuse the guest or owner group.                                                                                                      | [Invite collaboration](work/invite-collab.md)  | 2026-11-27 |
| Copilot Sol as a subagent route                            | DEFERRED  | The route failed once; Copilot Sol works in threads, so use those until the subagent route is verified.                                                                                          | 2026-11-27 thread                              | 2026-11-27 |
| Lazy-load the resume picker                                | DEFERRED  | The picker works; keep lazification as a separate startup-performance follow-up.                                                                                                                 | [Lazy boot](work/lazy-boot.md)                 | 2026-11-27 |
| Render-parity ID numbering                                 | DEFERRED  | Keep stable case numbering as a separate baseline follow-up.                                                                                                                                     | [Deterministic tooling](work/deterministic.md) | 2026-11-27 |
| Adding `/jobs` to the web activity kinds                   | DEFERRED  | The kinds on main are run, decision, trace, health, trigger, plugin and session, so `/jobs` would need a new kind and its owner.                                                                 | [Activity](../plugins/activity/README.md)      | 2026-11-27 |
| Production and accessibility lint                          | DEFERRED  | Keep the unused-code gate and the lint ratchet; add rules that only matter in production or for accessibility as a follow-up.                                                                    | [Unused code gate](27-unused-code-gate.md)     | 2026-11-27 |
| `team.commitTrailers` off switch and `MAOCODE_NO_TRAILERS` | DEFERRED  | Commits made in an agent's own shell carry no trailer; the opt-out is covered by the switch and the environment flag in [VISION §6.18](../VISION.md).                                            | 2026-11-27 thread                              | 2026-11-27 |
| Remote-cmds remote-B7 generation race                      | DEFERRED  | A remote admin batch could read an older generation and act on it; defer until the remote admin batch has a recorded failing case.                                                               | 2026-11-27 thread                              | 2026-11-27 |
| Nixfiles launcher for the global `mao`                     | DEFERRED  | Wire the packaged CLI into the user's nixfiles `devClis` so every host runs the same build.                                                                                                      | [CLI](../apps/cli/README.md)                   | 2026-11-27 |
| Widen the production Worker allowlist beyond threads       | CANDIDATE | The broader hosted app is a local test fixture only. Choose and review the public operation set before any separately authorized edge rollout.                                                   | [Adapters](work/adapters.md#lead-decisions)    | 2026-11-27 |

## Follow-ups from the night of 2026-11-27

Items the night put off, recorded here so they outlive the thread folder (`wave5-queue.md`).

| Item                                                    | Status   | Why                                                                                                                                                                                                                                                                                                          | Source                                                                                       | Date       |
| ------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------- |
| Firecracker fork flake in the `microvm` system test     | OPEN     | The fake Firecracker host's stdout mismatch reproduces on clean `main@origin` (line 266), so it is a baseline red, not a regression; fix it or pin the fixture.                                                                                                                                              | [Verification debt NF1](17-verification-debt.md)                                             | 2026-11-27 |
| Stray `⋯` focus ring while the overflow menu is open    | DEFERRED | Cosmetic, and no reliable repro at 390 px in the panel-palette flow; fold it into the next shell-slot change when a keyboard repro exists.                                                                                                                                                                   | [Verification debt NF2](17-verification-debt.md)                                             | 2026-11-27 |
| Viewer-role browser sessions (read-only exposure group) | DEFERRED | A viewer needs an explicit read-only exposure group; the guest ceiling and the access requests refuse a viewer rather than widening exposure.                                                                                                                                                                | [Verification debt NF3](17-verification-debt.md), [VISION §6.16](../VISION.md)               | 2026-11-27 |
| Multipart uploads on Cloudflare Workers                 | DEFERRED | No upload route has been designed for the Workers runtime yet; design it with drop D6 and the Workers storage seam before proving it.                                                                                                                                                                        | [Verification debt NF4](17-verification-debt.md), [drop](../plugins/drop/README.md)          | 2026-11-27 |
| Vendoring the Mermaid build as a local lazy chunk       | OPEN     | The thread's mermaid fence loads jsDelivr inside its sandboxed frame, so an offline reader sees the source; serve the pinned build from `mao serve` and keep the CSP.                                                                                                                                        | [Verification debt NF6](17-verification-debt.md)                                             | 2026-11-27 |
| CircleCI native config on Arm Docker Gen 2              | DEFERRED | A `.circleci/config.yml` could pick the 6 credits/min Arm class instead of the GitHub Actions pipeline's 10, but it would duplicate every step; worth it only if CircleCI becomes the main lane.                                                                                                             | [ci-providers](work/ci-providers.md)                                                         | 2026-11-29 |
| Batch landings into one push                            | OPEN     | Every push pays `changes` + `checks` (40 CircleCI credits) before a test runs; at ~65 pushes a day the free month lasts about six days. Needs the land queue to push several landings at once.                                                                                                               | [ci-providers](work/ci-providers.md)                                                         | 2026-11-29 |
| CI runner not yet timed                                 | OPEN     | The workflows select their runner through the `CI_RUNNER` variable (Blacksmith, else `ubuntu-latest`) and ship a disposable-guest installer, but no Blacksmith or self-hosted run has been timed, so the README's estimates are still GitHub-hosted ones.                                                    | [Verification debt NF7](17-verification-debt.md), [README](../README.md#ci)                  | 2026-11-27 |
| Batched tool step not benchmarked                       | OPEN     | Read-only tools overlap to a cap of 8 with results in model order; the wall-clock win of a ten-read step is measured nowhere yet.                                                                                                                                                                            | [Verification debt NF8](17-verification-debt.md), [VISION §3.28](../VISION.md)               | 2026-11-27 |
| Provider-side native spawn-cache measurement            | OPEN     | The child's brief left the cached prefix (`spawn-cache.v2026-11-29.md`: 60 tokens/spawn, byte-identical prefix proven); a real hit/latency/cost number needs an API-key account, and this machine carries subscription CLIs only. The Vibe route cannot show it (an external CLI never receives our prompt). | [spawn-cache plan](work/spawn-cache.v2026-11-29.md), [bench](../bench/spawn-cache/README.md) | 2026-11-29 |

## Follow-ups from 2026-11-28

| Item                                           | Status   | Why                                                                                                                                                                 | Source                               | Date       |
| ---------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------- |
| asciinema `.cast` export of a TUI replay tape  | DEFERRED | Our own `.maoreplay` stays the playback source; a `.cast` is a viewer-compatibility export and a second writer to keep in step with the record kinds.               | [Replay](work/replay.v2026-11-27.md) | 2026-11-28 |
| Playwright trace kept on a failed browser test | DEFERRED | A trace is a browser debugging artifact, not what the offline player reads; keep it as an attachment to a red scene (retain-on-failure) rather than a replay input. | [Replay](work/replay.v2026-11-27.md) | 2026-11-28 |

## Follow-ups from 2026-11-29

| Item                                                 | Status   | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Source                                                   | Date       |
| ---------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------- |
| Pin the dial of `web.fetch` and URL artifact sources | DEFERRED | Both plugins are handed a generic `HttpClient`, which dials the connection after the guard checked the addresses, and neither pin works there (measured 2026-11-29): sending the request to the checked address makes `FetchHttpClient` send that address as the `host` header, and an `https:` address literal fails certificate identity. Two ways out, both outside the two plugins: a host-supplied client on `HttpAgentOptions.lookup` (Node's agent takes the pinned lookup and keeps Host/SNI), or our own HTTP client over `effect/socket`, whose `TlsUpgradeOptions.servername` keeps SNI while dialing an address. | [17-verification-debt](17-verification-debt.md) WT4, AT2 | 2026-11-29 |

## Browser session lifetime (tracker O13)

| Item                                                     | Status | Why                                                                                                                                                                                                                                                                | Source                   | Date       |
| -------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | ---------- |
| An idle window (8 h) that ends an unused browser session | OPEN   | It changes a shipped default: a browser left open over a night would have to sign in again, and the tracker's 8 h needs the user's agreement before it becomes the default. `web.extend` and the ceiling landed without it, so the resolver gained no new refusal. | work/session-lifetime.md | 2026-11-29 |
| A shipped 7 d maximum lifetime instead of today's 30 d   | OPEN   | `plugins.builtin.web-app.config.sessionMaxDays` defaults to `sessionDays` (30 d) so the ceiling changes no existing behavior; lowering the default is one config line once the user agrees to shorter-lived sessions.                                              | work/session-lifetime.md | 2026-11-29 |

## LAN carrier: resume and portals

| Item                                                 | Status   | Why                                                                                                                                                                           | Source                                                     | Date       |
| ---------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------- |
| Refresh the reach on every resume                    | DEFERRED | Credentials reuse the join reach; a rebound listener leaves a stale candidate until timeout. Refresh needs the installation to report its current reach in the resume answer. | [LAN carrier](work/lan-carrier.v2026-11-27.md#1a-progress) | 2026-11-28 |
| A closed portal over the LAN does not end the viewer | OPEN     | The listener's per-connection scope waits on the peer, so the viewer hangs instead of answering 502. Give the carrier a host-side close signal.                               | [LAN carrier](work/lan-carrier.v2026-11-27.md#1a-progress) | 2026-11-28 |

| A portal attach and a resume two processes can drive | OPEN | `mao join` pairs a fresh device key and stores no credentials, so no CLI pairs this installation's own key as a peer or reuses the token a resume needs. Both paths are proven in-process only; the system proof covers LAN join between two `mao serve` processes. | [LAN carrier](work/lan-carrier.v2026-11-27.md#1a-progress) | 2026-11-28 |

| Usage chart hourly/daily buckets | DEFERRED | Needs a bucket key in both stores and a `bucket` field on the report; the four owner-asked breakdowns do not need it, and a chart that lies about its window is worse than none. | [usage charts](work/usage-charts.md#5-deferred-with-the-reason) | 2026-11-29 |
| Usage chart machine dimension | DEFERRED | tokitoki has `machine`; a maocode usage row carries no host, so this is a new recorder field (a remote-origin column), not a chart change. | [usage charts](work/usage-charts.md#5-deferred-with-the-reason) | 2026-11-29 |
| Each account's live quota on the usage chart | DEFERRED | `accounts.list` reads quota through each provider CLI (seconds per read, `unknown` for Vibe); the chart stays on recorded calls, and a quota gauge belongs with the account, not the spend. | [usage charts](work/usage-charts.md#5-deferred-with-the-reason) | 2026-11-29 |

## ui-control adapters (chunks 2-7)

| Item                                                                    | Status   | Why                                                                                                                                                                                                                                                                                                                                                                                                            | Source                                                                                    | Date       |
| ----------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------- |
| The palette and the keys dispatch through the page's `UiController`     | DEFERRED | The catalogue, the bindings, the controller, the tool list and now the tool calls are landed and proven (`page.<name>` runs through `run` and answers the frame), but `main.ts` still runs a palette row's action directly (`PaletteRan`), so a click reaches the same Messages without going through `run`. Wiring it needs the shell's `page.dispatch` to resolve after the update, which is its own change. | [ui-control commands](work/ui-control-commands.md#chunks-in-order-disjoint-files)         | 2026-11-29 |
| `tui.tools` and `tui.call` answer through the terminal's `UiController` | DEFERRED | `TuiControl.make` passes the nine checks, but `pairing.ts` still runs `TuiActions.of(name)` directly: the runtime hands the loop a controller next, and the two human commands (`tui.interrupt`, `tui.approve`) start refusing with `authority` instead of a policy string.                                                                                                                                    | [ui-control commands](work/ui-control-commands.md#chunks-in-order-disjoint-files)         | 2026-11-29 |
| A file-backed replay driver over `records()`                            | DEFERRED | Both controllers write the log the conformance kit checks (`records one entry per call`); writing it to a file, re-running it and comparing frames is a driver, not a contract change.                                                                                                                                                                                                                         | [ui-control commands](work/ui-control-commands.md#deferred-recorded-not-silently-dropped) | 2026-11-29 |
| Each island's state in the page's frame                                 | DEFERRED | `UiSnapshot.islands` is `{}` on the web until the Effect UI migration gives an island an id-addressed state; a driver reads the layout from the layout actions meanwhile.                                                                                                                                                                                                                                      | [ui-control commands](work/ui-control-commands.md#deferred-recorded-not-silently-dropped) | 2026-11-29 |

## Owner-delegated decisions 2026-11-29

| Item                                                 | Status   | Why                                                                                                                                                                                                             | Source                                                                 | Date       |
| ---------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------- |
| Persistent per-project opt-in that loosens approvals | DEFERRED | Headless keeps `ask` and names the per-run and per-thread opt-ins; a project file may only tighten the mode, so a trusted-project or profile opt-in needs its own design of who sets it and where it is stored. | [13-cli §3.4](13-cli.md#34-one-shot--headless-preferred)               | 2026-11-29 |
| Automated unattended WebMCP pairing on real profiles | REJECTED | A pairing lets a caller act as the tab's human principal; minting one without the person's click would let any script holding a CLI token drive a signed-in page.                                               | [webmcp research](work/webmcp-research.md#pairing-decision-2026-11-29) | 2026-11-29 |
| Short-lived, scratch-only WebMCP pairing opt-in      | DEFERRED | Needs a design that provably cannot reach a real profile (scratch marker, expiry, one tab); Playwright on a scratch instance covers unattended checks today.                                                    | [webmcp research](work/webmcp-research.md#pairing-decision-2026-11-29) | 2026-11-29 |

## Integration queue: batches

| Item                                          | Status   | Why                                                                                                                                                                                                                                                                                                                     | Source                                                                  | Date       |
| --------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------- |
| A git base lands one entry at a time          | DEFERRED | `workspaces.stack` is jj-only: a git branch has no scratch bookmark to stack on, so a batch over a git base is refused as `WorkspaceStackUnsupported` and the queue falls back to `batchSize: 1`. Stacking a git base needs its own protocol (a temp branch, a worktree per half, a gate that reads it).                | [merge queue](work/intqueue.md#chunk-d--batches-with-bisection-decided) | 2026-11-29 |
| Cancel one running entry, not its whole batch | DEFERRED | A running entry's `runId` is the batch run, so `integrations.cancel` cancels the batch: the other entries settle `cancelled` at the run's next step boundary. Per-entry cancellation needs the batch body to read a cancel signal per unit at each gate.                                                                | [merge queue](work/intqueue.md#chunk-d--batches-with-bisection-decided) | 2026-11-29 |
| Bisection assumes one culprit                 | DEFERRED | Prefix bisection finds the first entry whose prefix turns the gate red; a batch with two unrelated failures costs one extra round of probes after the first is removed, and a failure that is not prefix-monotone (an interaction between two entries) names the later one. Both still land every entry the gates pass. | [merge queue](work/intqueue.md#chunk-d--batches-with-bisection-decided) | 2026-11-29 |

## Composition: manifests and the loader tables

| Item                                                                              | Status | Why                                                                                                                                                                                                                                                                                                                                                 | Source                                                                              | Date       |
| --------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------- |
| Split the scripted-model script Schema into `plugins/models`' `contracts` subpath | LANDED | The Schema and `toTurn` now live in `plugins/models/src/contracts.ts`, so `apps/cli/src/scripted.ts` reads `@maocode/models/contracts` and the `allow.json` review is gone; the provider stayed in `scripted.ts`. Why it was never a manifest question: the boot's static import of the plugin package is what put the models chunk in its closure. | [composition](work/composition.md#what-a-boot-reads-of-a-plugin-and-where-it-lives) | 2026-11-29 |

## Test selection: Ataraxy combo

| Item                                                         | Status   | Why                                                                                                                                                                                               | Source                                                            | Date       |
| ------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------- |
| `weave-driver` as the jj merge tool for land-queue conflicts | DEFERRED | Not test selection; worth it only once the queue's conflict count says agents lose time to same-file false conflicts. Prebuilt, MIT/Apache, documents a jj invocation.                            | [15-inspiration TS2](15-inspiration.md#test-selection-2026-11-29) | 2026-11-29 |
| Use land's recorder binary itself on Linux CI                | OPEN     | No license file, so all rights reserved; it works (measured on `emi-wsl`) and would save writing the `strace` adapter. Needs the owner to ask Ataraxy Labs for permission, or the hosted product. | [test-select §6](work/test-select.md#6-ataraxy-combo)             | 2026-11-29 |
| Run the units that reach the riskiest change first           | DEFERRED | `inspect`'s blast radius, rebuilt from our graph; ordering only helps once a selection still takes minutes.                                                                                       | [15-inspiration TS5](15-inspiration.md#test-selection-2026-11-29) | 2026-11-29 |

## Child threads and auto-archive

| Item                                                     | Status   | Why                                                                                                                                                                            | Source                               | Date       |
| -------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ | ---------- |
| A web and TUI view of a thread's archive holds           | DEFERRED | `threads.archiveHolds` and `threads.housekeeping` reach the CLI, MCP and agents; a panel row is a separate UI chunk with its own screenshots.                                  | 09-decisions.md (auto-archive holds) | 2026-11-29 |
| A lead agent answering a child's question for its person | OPEN     | `questions.answer` refuses every agent so a person's decision is never taken by a model; a delegated authority (the person lets their lead answer) needs a grant design first. | 09-decisions.md (expired question)   | 2026-11-29 |

## Chat-platform bots

| Item                                                             | Status   | Why / reopen condition                                                                                                                                        | Source                                                                        | Date       |
| ---------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------- |
| Slack and Telegram adapters                                      | DEFERRED | Slack proves the seam on a second threaded platform after Discord; Telegram follows with a presence/privacy-mode proof.                                       | [Platform comparison](work/chat-bots.md#tech-choices-and-platform-comparison) | 2026-11-29 |
| WhatsApp Business Cloud                                          | DEFERRED | Validate Meta use-case and market eligibility, business identity, cost and inbound 1:1 flow first. Do not promise arbitrary groups or use unofficial clients. | [Platform comparison](work/chat-bots.md#tech-choices-and-platform-comparison) | 2026-11-29 |
| Cross-installation binding, Discord interactions and attachments | DEFERRED | Prove owner-side exact-resource start scope, T31 actor-checked interactions, and separate private media ingest/export policy before enabling each.            | [Chat bots plan](work/chat-bots.md)                                           | 2026-11-29 |
| Other chat networks and public/shared audiences                  | DEFERRED | Each needs a requested use case, verified delivery and audience controls; no ambient history import or mirroring.                                             | [Chat bots plan](work/chat-bots.md)                                           | 2026-11-29 |

## Owner decision 2026-12-01

| Item                                          | Status   | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Source                                                    | Date       |
| --------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- | ---------- |
| A profile or project carries `cli.barePrompt` | DEFERRED | The setting is landed and switchable per installation, but `ProfileConfig` holds plugin switches and approvals only, and the refusal is decided from `<home>/config.json` before any parser or runtime exists. A profile deciding it needs a second, pre-boot resolver (the `select` chain plus each document's `use`/`extends` chain) on the typo path, which is the boot the guard exists to avoid; the alternative — reading it after a boot — makes the same command line mean two things. Installation scope serves the intent meanwhile: `mao config set cli.barePrompt chat`. | [13-cli §3.2](13-cli.md#32-entry-points-and-global-flags) | 2026-12-01 |

## Already recorded in a topic plan

| Topic                          | Where the rows are                                                                   | Rows |
| ------------------------------ | ------------------------------------------------------------------------------------ | ---- |
| Thin client                    | [03-harness.md](03-harness.md#performance-budgets)                                   | 5    |
| Effect UI and the TUI renderer | [30-effect-ui.md](30-effect-ui.md#6-open-for-later)                                  | 2    |
| Install-less sharing           | [29-install-less-sharing.md](29-install-less-sharing.md#5-design-unchanged-deferred) | 5    |
