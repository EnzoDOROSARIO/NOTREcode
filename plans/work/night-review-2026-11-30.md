# Night review: the executor commits of 2026-11-29 22:50 → 2026-11-30 10:06

Status: findings recorded, none fixed here. Resume here: dispatch the fix orders N1–N40 of batch N3
(`next-twenty-n3.md`, outside the repository); N39 waits for the owner (end of this file).

## Scope and method

Window: `::main@origin & committer_date(after:"2026-11-29 22:50")` at `3ca93d937fb7`, 688 commits (1802 files,
+101k −22k lines), almost all from DeepSeek V4.1 Flash executors gated only by focused tests. The added lines were
scanned mechanically (`node:*`, `as unknown as`, `vi.mock`/`vi.fn`, `skip`/`skipIf`/`.only`, `oxlint-disable`, `@ts-*`,
`expect(true)`, `as any`, fixed sleeps). The commits were split into eight slices (TUI ×2, web ×2, CLI/packages/deploy,
plugins a–l, plugins m–z, tooling/docs/plans), each read diff by diff, biggest and `feat`/`fix` first, for what focused
gates miss. Every finding was checked against the tree at `main@origin`; the high ones were re-read by the lead.

The mechanical scan is clean: no `node:*` import, no `as unknown as`, no mock; every new `oxlint-disable` carries a reason;
the new `skipIf`s are platform or tool presence, one of which (vps-tls) skips on every CI run (#64). Every knip and lint
cap moved down. The damage is elsewhere: **one system test is red on main** (#5), an agent can press a person's keys
(#1), two authorization holes (#2, #3), features that reach no channel or exist only in their tests, and proofs that
cannot fail.

## Findings, ranked

| #   | Sev  | Commit       | Where (main@origin)                                                   | What is wrong                                                                                                                         | Order |
| --- | ---- | ------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 1   | high | 625eff7e48be | apps/tui/src/app/ui-control.ts:320-357                                | `tui.screen.act` (authority `any`, caller-asserted `confirm`) lets a paired agent allow pairing, resume goals and held runs, revoke sessions. | N1    |
| 2   | high | 38770b0e90c0 | plugins/members/src/plugin.ts:332                                     | Sharing a thread with peer B revokes peer A's capability (`unsignShare` without the participant).                                     | N2    |
| 3   | high | 0bcd5848d9f3 | packages/runtime/src/exposure.ts:480-492                              | `team.repos` / `team.policy` missing from `adminOperations`: any `@tools` client or relay device can re-key a team and open its joins. | N3    |
| 4   | high | 2367863ad4f4 | plugins/delegation/src/plugin.ts:371-463                              | Hand-back resume compares new run ids with old ones: the hand-back is reported as the result and the coordinator pays an extra turn. | N5    |
| 5   | high | 30b0ae539673 | apps/cli/test/ui-assets.system.test.ts:63-66                          | Reads `plugins/backlog/ui/ready.html`, which the commit deleted: system suite red on main.                                            | N6    |
| 6   | high | e5ecfe541453 | plugins/runs/src/runs-plugin.ts:1881                                  | "Other agents" panel never contributed; its test compares the constant with itself.                                                   | N7    |
| 7   | high | 694503d7804a | tooling/land/cache.ts:28-31, gates.ts:48-67                           | The land's result cache keys gates without `.oxlintrc.json`, `knip.jsonc`, `.oxfmtrc.json`, `package.json`: a config-only land skips lint. | N8    |
| 8   | high | e7bb09b0eae0 | apps/cli/src/release-key.ts:100-105                                   | Placeholder release key refuses every release; the hint's `--allow-unsigned` is never consulted there.                               | N9    |
| 9   | med  | 8ac4f9d0de7a | apps/tui/src/app/screens/team.ts:115-140                              | `/team` `a`/`x`/`s` call `team.decide` / `team.steer.ask`, which do not exist; frames re-recorded to advertise them.                  | N13   |
| 10  | med  | 8ac4f9d0de7a | apps/tui/src/app/screens/elsewhere.ts:83-91                           | `/elsewhere` listed on every local install, loads `runs.elsewhere`, which does not exist; test feeds a synthetic answer.              | N13   |
| 11  | med  | 462c8cc04283 | plugins/runs/src/simulate.ts:412                                      | `runs.simulate` has no exposure entry: no CLI, MCP, tool or palette (golden rule 3).                                                  | N4    |
| 12  | med  | 126db95e525b | plugins/watchtower/src/contracts.ts:294                               | `watchtower.runs` has no exposure; README documents `mao op run` as the workaround.                                                   | N4    |
| 13  | med  | b8e13c5d2ea0 | plugins/federation/src/exposures.ts                                   | `federation.remoteThreads.cached` reaches no channel; `.record` has no `Internal` row.                                                | N4    |
| 14  | med  | 7e593ee4c30b | apps/cli/src/lkg/swap.ts:249-345                                      | Binary `mao upgrade` reinstalls the running version or silently downgrades a newer one.                                              | N10   |
| 15  | med  | 01bff45eb680 | apps/tui/src/app/first-frame.ts:30-36                                 | One first-frame cache per home: a `--url` session's thread titles are painted by the next local start.                              | N11   |
| 16  | med  | dad9640da4e0 | apps/tui/src/app/update.ts:1629-1650                                  | Any `Failed` restores the in-flight draft while the send still lands: Enter sends it twice.                                          | N12   |
| 17  | med  | 2f15932efac2 | plugins/triggers/src/pipeline.ts:232-289                              | A dry run or rate-limited redelivery overwrites the failed firing a retry resumes: succeeded steps run again.                         | N17   |
| 18  | med  | 0ce1008cb0d7 | plugins/triggers/src/sources/kernel.ts:449                            | Plugin-lifecycle events keyed `plugin:${seq}`; seq restarts per process, so after a restart they are deduped forever.                | N17   |
| 19  | med  | 09b27846c6bf | apps/web/src/web/views/plugin-manager-component.ts:187,1087           | Revert on one plugin's page restores every plugin's files from that boot; the confirm does not say so.                               | N19   |
| 20  | med  | 9001e7e27b8a | plugins/spaces/src/ui/spaces.ts:940-962                               | Attach, drop and Remove overwrite the unsaved page draft.                                                                             | N20   |
| 21  | med  | 08b04a62b88f | plugins/workspace-jj/src/recipe.ts:139,183                            | A withheld recipe (untrusted project) is only logged: the workspace is created with setup silently skipped.                          | N30   |
| 22  | med  | 8b1a603b5235 | packages/runtime/src/backup.ts:227                                    | Restore joins manifest paths unchecked: `home/../…` writes outside the home (pre-existing, kept by the rewrite).                      | N35   |
| 23  | med  | e3d77e3a03e1 | plugins/memory/src/tui/memory.ts:97                                   | Memory, drafts and traces filters are keystroke-only; memory's search was a command before (golden rule 12).                        | N12   |
| 24  | med  | 6a406552b0a7 | plugins/watchtower/src/tui/watchtower.ts:180-188                      | Enter on an unscanned map still prints "nothing moved", the false zero the commit removed from the list.                             | N14   |
| 25  | low  | 9056c8596a34 | plugins/observability/src/tui/traces.ts:66-84                         | `/errors` on a store with no failure reads as a typo; every keystroke reads the store.                                                | N15   |
| 26  | low  | df71d03dc911 | plugins/observability/src/tui/decisions.ts:99-108                     | Details on a row prints the whole 50-entry ring, not that row.                                                                         | N15   |
| 27  | med  | b4fa8c81b248 | tooling/fleet-lead/drain.ts:166-209                                   | `fleet drain` writes back a queue read before the lock and the land: a line added meanwhile is lost.                                 | N36   |
| 28  | med  | 8c1c24bb0503 | AGENTS.md:92; package.json:7                                          | AGENTS.md calls `node --run check` focused; the script still runs the full suites; `tooling/check-changed` is unwired, `test:select` absent. | N37   |
| 29  | med  | a3cadcb483e7 | apps/cli/src/commands/serve-restart.ts:131                            | "Restart the managed service an update replaced" has no caller.                                                                      | N10   |
| 30  | med  | cfa7d4247503 | packages/runtime/src/advisor-builtin.ts:5-16                          | `autoConsult`, `handbackAdvice` cannot be set (no Schema field), yet README and a hint tell users to set them.                       | N26   |
| 31  | med  | f5e6a16cc02f | plugins/agent-runtimes/src/protocol-codex-app-server.ts               | Codex app-server protocol unregistered, and would hang on its first approval request.                                                 | N28   |
| 32  | med  | 7299e439d6dd | plugins/integration-queue/src/cache-consult.ts                        | "Consult the shared result cache before a gate": the gate never calls it.                                                             | N38   |
| 33  | low  | 36acaa1e9389 | plugins/triggers/src/tui/triggers.ts:160-168                          | Preview (a dry run) takes two presses and pushed Remove off the footer even at 120×40; frame re-recorded over it.                    | N16   |
| 34  | med  | eee7d6777a47 | plugins/self-improve/src/settings.ts:76                               | `signalAdvice` is never read; the judge module is test-only.                                                                          | N29   |
| 35  | med  | d737abddc2a5 | apps/web/src/web/views/islands/team-component.ts:57-74                | "Join with a link" accepts a link format nothing produces; invite shows only the bare code.                                          | N21   |
| 36  | med  | 74f2bcebb8d0 | apps/web/test/problems-panel.system.test.ts:197-201                   | Refresh test passes with Refresh a no-op; its two phone captures are byte-identical.                                                  | N22   |
| 37  | med  | 55879bb2487b | apps/web/src/web/views/traces-component.ts:51-73                      | Traces filters bypass the typed URL-state API.                                                                                        | N21   |
| 38  | med  | 39ef29b599ef | apps/web/src/web/views/budgets-component.ts                           | Budget resume exists twice (palette without confirm, island with); island actions of the night are not page commands.               | N23   |
| 39  | med  | 9001e7e27b8a | plugins/spaces/src/ui/spaces.ts:68,194                                | Hard-coded 20 MiB attach limit; the hint names a setting that cannot lift it, as a JSON path.                                        | N20   |
| 40  | med  | e3f3ffc7efd0 | plugins/fleet/src/workspace-operations.ts:158,209                     | Placement refusal names `fleet.drain --to here`, a flag that does not exist; placement has no operation at all.                      | N27   |
| 41  | med  | fe909dbc14d7 | apps/cli/src/errors.ts:117-124                                        | `--verbose` never shows the cause chain: no caller passes `verbose`.                                                                  | N33   |
| 42  | med  | several      | descriptor-guard, toolchain-fix, host-pressure-darwin, maintenance-channel-federation, team requests, packSnapshot, chat-bridge/discord | "feat" modules imported only by their tests; bench/payload README claims compression is a setting.                    | N39   |
| 43  | low  | 438c039695fc | apps/cli/src/commands/plugins.ts:205-211                              | `mao plugins list` lost every description (replaced by `enabled`); parity artifacts re-recorded over it.                            | N34   |
| 44  | low  | d5f8eb301357 | apps/web/src/web/views/mention-composer.ts                            | Mention list closes on every keystroke and reopens: flicker, active row reset.                                                       | N25   |
| 45  | low  | 9adb2dfd981b | apps/web/src/web/url-state.ts:62                                      | Team panel's pick and owner filter are page-global: two panels follow each other; switching team keeps the old filter.              | N21   |
| 46  | low  | 3c059b5645e5 | plugins/tools-core/src/sandbox.ts:111                                 | Memory-cap hint's command ends in `'.` inside the code span: invalid JSON when copied.                                               | N31   |
| 47  | low  | 17519e600fc5 | plugins/artifacts/src/plugin.ts                                       | S3/R2 setup hint is "edit this JSON".                                                                                                 | N31   |
| 48  | low  | f74b0298d109 | plugins/ai-accounts/src/harness.ts                                    | Nix hint names `nixapply`, the owner's private alias.                                                                                 | N31   |
| 49  | low  | 0f1b3442fd60 | plugins/plugin-manager/src/preset-engine.ts                           | A user preset named like a built-in is listed but never applied, silently.                                                           | N31   |
| 50  | low  | 3d5bcf3b9866 | plugins/workspace-jj/src/shell-trailers.ts:54,171                     | The thread trailer replaces the user's own `commit_trailers`.                                                                         | N30   |
| 51  | low  | 8f0d98362268 | plugins/watchtower/src/weekly.ts                                      | Receipt id outside the journal: a recovered run leaves a receipt "started" forever.                                                  | N32   |
| 52  | low  | bfaa3706f872 | plugins/fleet/src/worker.ts                                           | Worker keep-awake hold cannot be switched off.                                                                                        | N27   |
| 53  | low  | c674a2434a9a | plugins/integration-queue/src/tui/queue.ts:134                        | Refusal hint has a `<thread>` placeholder though the row knows the thread.                                                           | N18   |
| 54  | low  | 3704d224c42c | plugins/drafts/src/tui/drafts.ts:45-50                                | Header says `Drafts · 50` when more exist; nothing says `/` reaches them.                                                             | N18   |
| 55  | low  | 956f29d51c1d | plugins/config/src/tui/profiles.ts:27-40                              | Profiles and config screens hand-copy their Schemas; the copy already lacks two sources.                                             | N18   |
| 56  | low  | 90cc227598d6 | apps/web/test/shortcuts-commands.test.ts                              | Shortcut sheet test checks names only, never against the keys the shell binds.                                                       | N24   |
| 57  | low  | 59966471ccfa | apps/web/artifacts/e2-quality-firefox/0{5,6}-phone-dark-*.png         | "Dark" login shots are byte-identical to the light ones.                                                                              | N24   |
| 58  | low  | fe909dbc14d7 | apps/cli/src/errors.ts:82-96                                          | Unreadable-answer hint names `mao plugins update <id prefix>`, often not a plugin (`agent`).                                         | N33   |
| 59  | low  | 438c039695fc | apps/cli/src/commands/plugins.ts:110-185                              | Local width helpers duplicate `@maocode/cli-plugin` `cell-width.ts`.                                                                  | N34   |
| 60  | low  | e46236885865 | plans/03-harness.md:54-129; verification/src/checks/startup.ts        | Cite plans/17 T2, which the reconcile deleted; load misstated; TX2 renamed TX1 but still cited; T9 open after its verdict.          | N40   |
| 61  | low  | c7956c7162b8 | plugins/team/README.md:172; contracts.ts:240                          | README lists the dropped `team_grants`; `team.policy` promises `open`/`request` joins nothing enforces.                              | N40   |
| 62  | low  | 933f520abf69 | .agents/skills/migrate-dsh-plugin/SKILL.md                            | The port skill still builds Foldkit Bundles, which the night removed.                                                                 | N40   |
| 63  | low  | 3ba6c44850e7 | plugins/inbox/README.md:207; plans/14-gap-audit.md:155,511            | Cite deleted `ui/push.js` and `webmcp/ui/settings.js`.                                                                                | N40   |
| 64  | low  | 003a032387a4 | deploy/test/vps-tls-proxy.system.test.ts:80-90                        | Skips on every CI run (no caddy); `nix build` at module load.                                                                         | N40   |
| 65  | low  | 0b04a3532059 | plugins/{pools,best-of,workspace-jj,delegation,runs}/src/ui-metadata.ts | Same `PanelKind` interface copied into five plugins; one bordered-list style object in 48 files.                                   | —     |
| 66  | low  | caeb1dd0dac2 | apps/tui/test/screen-pairing.test.ts                                  | `/pairing` recorded only at 80×30; the decision runs against a fixture `pairing.decide`.                                             | —     |
| 67  | low  | 9bfcd3cc20b7 | apps/tui/test/__screens__/palette-query-80x24.txt                     | Policies commit re-recorded an unrelated palette frame that now hides the search row.                                                | —     |
| 68  | low  | bd7e34ea88f2 | prompt-history.ts, first-frame.ts, transcript-viewport.ts             | `PromptHistory.limit`, `FirstFrame.read`, `TranscriptViewport.total` read only by tests or nobody.                                  | N11   |

#65–#67 got no order (cap of 40, lowest value): #65 is a refactor across islands for the next web batch; #66 and #67
are one re-record each, to fold into the next TUI order that touches pairing or the palette.

## Patterns

1. **Feature in the test, not on main.** Several `feat` commits landed a module only its own test imports (#29, #32, #34,
   #42) or a UI bound to operations that do not exist (#9, #10). Focused gates pass because the test builds its own
   input. A cheap guard per surface beats review: N13's "every screen operation exists" test.
2. **Names-only proofs.** Tests that compare a constant with itself (#6), check a command name exists (#56), or
   re-assert the row already on screen (#36); captures byte-identical across states (#36, #57).
3. **Baselines re-recorded over regressions** (#9, #33, #43, #67): every frame or artifact diff needs its lost words
   named in the commit body.
4. **Human-only decisions** leak through any second entry point to the same key (#1); `humanOnly` covers only the palette.

## Needs the owner

1. N39: delete the eight orphan modules as deferrals, or order each wired.
2. N19: build a per-plugin revert, or keep the whole-set revert with the confirm naming the collateral.
3. N9: the release signing key (keygen, `MAOCODE_RELEASE_SIGNING_KEY`, public half in `apps/cli/src/release-key.ts`).
4. N27: plan fleet workspace placement operations, or keep it test-only.
